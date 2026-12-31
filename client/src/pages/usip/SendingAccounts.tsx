/**
 * SendingAccounts — Multi-provider sending account management page.
 * Lists all connected accounts with health stats, allows add/edit/delete,
 * and provides a per-account connection test action.
 */
import { useState, useEffect } from "react";
import { Link } from "wouter";
import { PageHeader, Shell, SubNav } from "@/components/usip/Shell";
import { trpc } from "@/lib/trpc";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { HelpTip } from "@/components/usip/HelpTip";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { confirmAction } from "@/components/usip/Common";
import { SharedMark, removeMailboxQuestion } from "@/components/usip/settings/SharedMailbox";
import {
  AlertCircle,
  CheckCircle2,
  ChevronRight,
  Clock,
  HelpCircle,
  Mail,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  Zap, AtSign, Layers
} from "lucide-react";

// ─── Types ────────────────────────────────────────────────────────────────────

type Provider = "outlook_oauth" | "amazon_ses" | "generic_smtp" | "sendgrid";
type WarmupStatus = "not_started" | "in_progress" | "complete";
type ConnectionStatus = "connected" | "error" | "untested";
type ReputationTier = "excellent" | "good" | "fair" | "poor";

interface AccountForm {
  name: string;
  provider: Provider;
  fromEmail: string;
  fromName: string;
  replyTo: string;
  oauthAccessToken: string;
  oauthRefreshToken: string;
  smtpHost: string;
  smtpPort: string;
  smtpSecure: boolean;
  smtpUsername: string;
  smtpPassword: string;
  sesRegion: string;
  /** SendGrid API key. Blank on an edit means "keep the stored key". */
  sendgridApiKey: string;
  imapHost: string;
  imapPort: string;
  imapSecure: boolean;
  imapUsername: string;
  imapPassword: string;
  dailySendLimit: string;
  warmupStatus: WarmupStatus;
}

const defaultForm: AccountForm = {
  name: "",
  provider: "generic_smtp",
  fromEmail: "",
  fromName: "",
  replyTo: "",
  oauthAccessToken: "",
  oauthRefreshToken: "",
  smtpHost: "",
  smtpPort: "587",
  smtpSecure: false,
  smtpUsername: "",
  smtpPassword: "",
  sesRegion: "us-east-1",
  sendgridApiKey: "",
  imapHost: "",
  imapPort: "993",
  imapSecure: true,
  imapUsername: "",
  imapPassword: "",
  // What the guided setup and the import start with too; it was 500 here.
  dailySendLimit: "50",
  warmupStatus: "not_started",
};

/** Default IMAP host/port hints per provider */
const IMAP_DEFAULTS: Record<Provider, { host: string; port: string }> = {
  outlook_oauth: { host: "outlook.office365.com", port: "993" },
  amazon_ses: { host: "", port: "993" },
  generic_smtp: { host: "", port: "993" },
  // Send-only: there is no inbox to point IMAP at.
  sendgrid: { host: "", port: "993" },
};

// ─── Helpers ──────────────────────────────────────────────────────────────────

const PROVIDER_LABELS: Record<Provider, string> = {
  outlook_oauth: "Outlook / M365 (OAuth)",
  amazon_ses: "Amazon SES",
  generic_smtp: "Generic SMTP",
  sendgrid: "SendGrid (API)",
};

const PROVIDER_ICONS: Record<Provider, string> = {
  outlook_oauth: "O",
  amazon_ses: "A",
  generic_smtp: "S",
  sendgrid: "G",
};

const PROVIDER_COLORS: Record<Provider, string> = {
  outlook_oauth: "bg-blue-100 text-blue-700",
  amazon_ses: "bg-orange-100 text-orange-700",
  generic_smtp: "bg-zinc-100 text-zinc-700",
  sendgrid: "bg-sky-100 text-sky-700",
};

function ConnectionBadge({ status }: { status: ConnectionStatus }) {
  if (status === "connected")
    return (
      <Badge className="gap-1 bg-emerald-100 text-emerald-700 border-emerald-200">
        <CheckCircle2 className="w-3 h-3" /> Connected
      </Badge>
    );
  if (status === "error")
    return (
      <Badge className="gap-1 bg-red-100 text-red-700 border-red-200">
        <AlertCircle className="w-3 h-3" /> Error
      </Badge>
    );
  return (
    <Badge className="gap-1 bg-zinc-100 text-zinc-500 border-zinc-200">
      <HelpCircle className="w-3 h-3" /> Untested
    </Badge>
  );
}

function ReputationBadge({ tier }: { tier: ReputationTier | null }) {
  // The unrated case FIRST. `map[tier] ?? map.fair` below would paint a mailbox
  // with too few recipients an amber "Fair" — trading the old lie ("Excellent"
  // for everyone) for a newer one, which is not a fix (audit 2026-09-20).
  if (!tier)
    return <Badge className="bg-zinc-100 text-zinc-500 border-zinc-200 text-xs">Reputation: not enough data</Badge>;
  const map: Record<ReputationTier, { label: string; cls: string }> = {
    excellent: { label: "Excellent", cls: "bg-emerald-100 text-emerald-700 border-emerald-200" },
    good: { label: "Good", cls: "bg-blue-100 text-blue-700 border-blue-200" },
    fair: { label: "Fair", cls: "bg-yellow-100 text-yellow-700 border-yellow-200" },
    poor: { label: "Poor", cls: "bg-red-100 text-red-700 border-red-200" },
  };
  const { label, cls } = map[tier] ?? map.fair;
  return <Badge className={`${cls} text-xs`}>{label}</Badge>;
}

function WarmupBadge({ status }: { status: WarmupStatus }) {
  const map: Record<WarmupStatus, { label: string; cls: string }> = {
    not_started: { label: "Warmup: Not started", cls: "bg-zinc-100 text-zinc-500 border-zinc-200" },
    in_progress: { label: "Warming up", cls: "bg-amber-100 text-amber-700 border-amber-200" },
    complete: { label: "Warmed up", cls: "bg-emerald-100 text-emerald-700 border-emerald-200" },
  };
  const { label, cls } = map[status] ?? map.not_started;
  return <Badge className={`${cls} text-xs`}>{label}</Badge>;
}

function UsageBar({ sent, limit }: { sent: number; limit: number }) {
  const pct = limit > 0 ? Math.min(100, Math.round((sent / limit) * 100)) : 0;
  const color =
    pct >= 90 ? "bg-red-500" : pct >= 70 ? "bg-amber-400" : "bg-emerald-500";
  return (
    <div className="space-y-1">
      <div className="flex justify-between text-xs text-muted-foreground">
        <span>{sent.toLocaleString()} sent today</span>
        <span>{limit.toLocaleString()} limit</span>
      </div>
      <div className="h-1.5 bg-muted rounded-full overflow-hidden">
        <div className={`h-full ${color} rounded-full transition-all`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

// ─── Account Form Dialog ──────────────────────────────────────────────────────

function AccountFormDialog({
  open,
  onClose,
  editId,
}: {
  open: boolean;
  onClose: () => void;
  editId?: number;
}) {
  const utils = trpc.useUtils();
  const [form, setForm] = useState<AccountForm>(defaultForm);

  // Fetch existing account data when editing
  const existingAccount = trpc.sendingAccounts.get.useQuery(
    { id: editId! },
    { enabled: !!editId && open },
  );

  // Pre-fill form when existing data loads
  useEffect(() => {
    if (editId && existingAccount.data) {
      const a = existingAccount.data;
      setForm({
        name: a.name ?? "",
        provider: (a.provider as Provider) ?? "generic_smtp",
        fromEmail: a.fromEmail ?? "",
        fromName: a.fromName ?? "",
        replyTo: a.replyTo ?? "",
        oauthAccessToken: "", // never pre-fill secrets
        oauthRefreshToken: "",
        smtpHost: a.smtpHost ?? "",
        smtpPort: a.smtpPort ? String(a.smtpPort) : "587",
        smtpSecure: a.smtpSecure ?? false,
        smtpUsername: a.smtpUsername ?? "",
        smtpPassword: "", // never pre-fill secrets
        sesRegion: a.sesRegion ?? "us-east-1",
        sendgridApiKey: "", // never pre-fill secrets — blank means "keep the stored key"
        imapHost: a.imapHost ?? "",
        imapPort: a.imapPort ? String(a.imapPort) : "993",
        imapSecure: a.imapSecure ?? true,
        imapUsername: a.imapUsername ?? "",
        imapPassword: "", // never pre-fill secrets
        dailySendLimit: String(a.dailySendLimit ?? 500),
        warmupStatus: (a.warmupStatus as WarmupStatus) ?? "not_started",
      });
    } else if (!editId) {
      setForm(defaultForm);
    }
  }, [editId, existingAccount.data]);

  // Reset form when dialog closes
  useEffect(() => {
    if (!open) setForm(defaultForm);
  }, [open]);

  const createMutation = trpc.sendingAccounts.create.useMutation({
    onSuccess: () => {
      utils.sendingAccounts.list.invalidate();
      toast.success("Account connected");
      onClose();
    },
    onError: (e) => toast.error(e.message),
  });

  const updateMutation = trpc.sendingAccounts.update.useMutation({
    onSuccess: () => {
      utils.sendingAccounts.list.invalidate();
      toast.success("Account updated");
      onClose();
    },
    onError: (e) => toast.error(e.message),
  });

  // Inline pre-save SMTP test — opens a real socket via the testConfig
  // procedure and surfaces the result both inline and as a toast.
  const [testResult, setTestResult] = useState<
    { ok: boolean; message: string } | null
  >(null);
  const testConfigMutation = trpc.sendingAccounts.testConfig.useMutation({
    onSuccess: (r) => {
      if (r.ok) {
        setTestResult({ ok: true, message: "Connection verified — SMTP handshake + AUTH succeeded." });
        toast.success("Connection verified");
      } else {
        setTestResult({ ok: false, message: r.error ?? "Connection failed" });
        toast.error(r.error ?? "Connection failed");
      }
    },
    onError: (e) => {
      setTestResult({ ok: false, message: e.message });
      toast.error(e.message);
    },
  });

  function set(field: keyof AccountForm, value: string | boolean) {
    setForm((f) => {
      const next = { ...f, [field]: value };
      // When provider changes, auto-fill IMAP host/port hints if currently empty
      if (field === "provider") {
        const hints = IMAP_DEFAULTS[value as Provider];
        if (!f.imapHost) next.imapHost = hints.host;
        if (!f.imapPort || f.imapPort === "993") next.imapPort = hints.port;
      }
      return next;
    });
  }

  // Another workspace's mailbox: only what is this one's to set is shown and sent.
  const sharedBy = editId ? existingAccount.data?.sharedBy ?? null : null;

  function handleSubmit() {
    if (editId && sharedBy) {
      updateMutation.mutate({ id: editId, name: form.name, fromName: form.fromName.trim() || null, replyTo: form.replyTo.trim() || null });
      return;
    }
    const payload = {
      name: form.name,
      provider: form.provider,
      fromEmail: form.fromEmail,
      // Emptied is emptied: blank used to keep the old one, so a Reply-to could never be taken off.
      fromName: form.fromName.trim() || null,
      replyTo: form.replyTo.trim() || null,
      oauthAccessToken: form.oauthAccessToken || undefined,
      oauthRefreshToken: form.oauthRefreshToken || undefined,
      smtpHost: form.smtpHost || undefined,
      smtpPort: form.smtpPort ? parseInt(form.smtpPort) : undefined,
      smtpSecure: form.smtpSecure,
      smtpUsername: form.smtpUsername || undefined,
      smtpPassword: form.smtpPassword || undefined,
      sesRegion: form.sesRegion || undefined,
      sendgridApiKey: form.sendgridApiKey || undefined,
      imapHost: form.imapHost || undefined,
      imapPort: form.imapPort ? parseInt(form.imapPort) : undefined,
      imapSecure: form.imapSecure,
      imapUsername: form.imapUsername || undefined,
      imapPassword: form.imapPassword || undefined,
      dailySendLimit: parseInt(form.dailySendLimit) || 50,
      warmupStatus: form.warmupStatus,
    };
    if (editId) {
      updateMutation.mutate({ id: editId, ...payload });
    } else {
      createMutation.mutate(payload);
    }
  }

  const isOAuth = form.provider === "outlook_oauth";
  const isSES = form.provider === "amazon_ses";
  const isSMTP = form.provider === "generic_smtp";
  const isSendGrid = form.provider === "sendgrid";
  const isBusy = createMutation.isPending || updateMutation.isPending || existingAccount.isLoading;

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{editId ? "Edit Sending Account" : "Connect Sending Account"}</DialogTitle>
        </DialogHeader>

        {existingAccount.isLoading && editId ? (
          <div className="py-8 flex items-center justify-center text-sm text-muted-foreground gap-2">
            <RefreshCw className="w-4 h-4 animate-spin" /> Loading account…
          </div>
        ) : (
          <div className="space-y-4 py-2">
            {/* Name */}
            <div className="space-y-1.5">
              <Label>Account name</Label>
              <Input aria-label="Account name"
                placeholder="e.g. Sales outreach — Outlook"
                value={form.name}
                onChange={(e) => set("name", e.target.value)}
              />
            </div>

            {sharedBy && (
              <p className="rounded-md border border-border bg-muted/40 p-2.5 text-xs text-muted-foreground">
                <span className="font-medium text-foreground">{sharedBy} shares {form.fromEmail} with this workspace.</span>{" "}
                Its sign-in, limits and warmup are set there. What you change here is this workspace's own.
              </p>
            )}

            {/* Provider */}
            {!sharedBy && <div className="space-y-1.5">
              <Label>Provider</Label>
              <Select value={form.provider} onValueChange={(v) => set("provider", v as Provider)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {/* A new Outlook mailbox comes from Sign in with Microsoft
                      (Settings, Connected accounts): a pasted token is never
                      used to send (rough-edges review, 2026-12-09). Kept for
                      editing a mailbox that already has it. */}
                  {(Object.entries(PROVIDER_LABELS) as [Provider, string][])
                    .filter(([k]) => editId || k !== "outlook_oauth")
                    .map(([k, v]) => (
                      <SelectItem key={k} value={k}>{v}</SelectItem>
                    ))}
                </SelectContent>
              </Select>
              {!editId && (
                <p className="text-[11px] text-muted-foreground" data-outlook-note="">
                  Outlook: connect it with Sign in with Microsoft under Connected accounts, and it appears here.
                </p>
              )}
            </div>}

            {/* From email / name */}
            <div className={sharedBy ? "" : "grid grid-cols-2 gap-3"}>
              {!sharedBy && <div className="space-y-1.5">
                <Label>From email</Label>
                <Input aria-label="From email"
                  type="email"
                  placeholder="you@company.com"
                  value={form.fromEmail}
                  onChange={(e) => set("fromEmail", e.target.value)}
                />
              </div>}
              <div className="space-y-1.5">
                <Label>From name</Label>
                <Input aria-label="From name"
                  placeholder="Your Name"
                  value={form.fromName}
                  onChange={(e) => set("fromName", e.target.value)}
                />
              </div>
            </div>

            {/* Reply-to */}
            <div className="space-y-1.5">
              <Label className="inline-flex items-center gap-1.5">Reply-to <span className="text-muted-foreground text-xs">(optional)</span><HelpTip id="sending.replyTo" /></Label>
              <Input aria-label="Reply-to"
                type="email"
                placeholder="replies@company.com"
                value={form.replyTo}
                onChange={(e) => set("replyTo", e.target.value)}
              />
              {isSendGrid && (
                <p className="text-[11px] text-muted-foreground">
                  Leave blank to collect replies inside Velocity (no inbox required) — configure the
                  reply domain in the <span className="font-medium">Inbound replies</span> card below.
                </p>
              )}
            </div>

            {!sharedBy && <>
            {/* OAuth fields */}
            {isOAuth && (
              <div className="space-y-3 border rounded-lg p-3 bg-muted/30">
                <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">OAuth credentials</p>
                {editId && (
                  <p className="text-xs text-amber-700 dark:text-amber-400">Leave blank to keep existing tokens. Only fill in to replace them.</p>
                )}
                <div className="space-y-1.5">
                  <Label>Access token</Label>
                  <Input aria-label="Access token"
                    type="password"
                    placeholder={editId ? "••••••• (unchanged)" : "ya29.xxx or EwA..."}
                    value={form.oauthAccessToken}
                    onChange={(e) => set("oauthAccessToken", e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>Refresh token</Label>
                  <Input aria-label="Refresh token"
                    type="password"
                    placeholder={editId ? "••••••• (unchanged)" : "1//xxx or M.C..."}
                    value={form.oauthRefreshToken}
                    onChange={(e) => set("oauthRefreshToken", e.target.value)}
                  />
                </div>
              </div>
            )}

            {/* SendGrid — API key only. No host, no port, no inbox. */}
            {isSendGrid && (
              <div className="space-y-3 border rounded-lg p-3 bg-muted/30">
                <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">SendGrid</p>
                <div className="space-y-1.5">
                  <Label>API key</Label>
                  <Input aria-label="API key"
                    type="password"
                    placeholder={editId ? "••••••• (leave blank to keep the current key)" : "SG.xxxxxxxx"}
                    value={form.sendgridApiKey}
                    onChange={(e) => set("sendgridApiKey", e.target.value)}
                  />
                  <p className="text-[11px] text-muted-foreground">
                    Needs <b>Mail Send</b> permission, and the From address below must be a
                    verified sender in SendGrid. Test connection checks both.
                  </p>
                </div>
                {/* The one thing a workspace must understand before choosing this
                    provider. An API key has no mailbox, so nothing polls for
                    replies — saying so here beats discovering it mid-campaign. */}
                <div className="rounded-md border border-amber-300/60 bg-amber-50 dark:bg-amber-950/20 p-2.5">
                  <p className="text-[11px] text-amber-900 dark:text-amber-200">
                    <b>Replies won't appear in Velocity.</b> SendGrid sends only — there's no
                    inbox behind an API key. Replies go to your <b>Reply-To</b> address, so set it
                    to a mailbox you've connected separately if you want to see them.
                  </p>
                </div>
              </div>
            )}

            {/* SES fields */}
            {isSES && (
              <div className="space-y-3 border rounded-lg p-3 bg-muted/30">
                <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">Amazon SES</p>
                <div className="space-y-1.5">
                  <Label>AWS Region</Label>
                  <Select value={form.sesRegion} onValueChange={(v) => set("sesRegion", v)}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {["us-east-1","us-west-2","eu-west-1","eu-central-1","ap-southeast-1","ap-northeast-1"].map((r) => (
                        <SelectItem key={r} value={r}>{r}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label>SMTP username</Label>
                    <Input aria-label="SMTP username"
                      placeholder="AKIAIOSFODNN7EXAMPLE"
                      value={form.smtpUsername}
                      onChange={(e) => set("smtpUsername", e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label>SMTP password</Label>
                    <Input aria-label="SMTP password"
                      type="password"
                      placeholder={editId ? "••••••• (unchanged)" : "SES SMTP password"}
                      value={form.smtpPassword}
                      onChange={(e) => set("smtpPassword", e.target.value)}
                    />
                  </div>
                </div>
              </div>
            )}

            {/* Generic SMTP fields */}
            {isSMTP && (
              <div className="space-y-3 border rounded-lg p-3 bg-muted/30">
                <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">SMTP credentials</p>
                <div className="grid grid-cols-3 gap-3">
                  <div className="col-span-2 space-y-1.5">
                    <Label>Host</Label>
                    <Input aria-label="Host"
                      placeholder="smtp.office365.com"
                      value={form.smtpHost}
                      onChange={(e) => set("smtpHost", e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label>Port</Label>
                    <Input aria-label="Port"
                      type="number"
                      placeholder="587"
                      value={form.smtpPort}
                      onChange={(e) => set("smtpPort", e.target.value)}
                    />
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <Switch
                    checked={form.smtpSecure}
                    onCheckedChange={(v) => set("smtpSecure", v)}
                    id="smtpSecure"
                  />
                  <Label htmlFor="smtpSecure">Use TLS/SSL (port 465)</Label>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label>Username</Label>
                    <Input aria-label="Username"
                      placeholder="you@example.com"
                      value={form.smtpUsername}
                      onChange={(e) => set("smtpUsername", e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label>Password / App password</Label>
                    <Input aria-label="Password / App password"
                      type="password"
                      placeholder={editId ? "••••••• (unchanged)" : "App password"}
                      value={form.smtpPassword}
                      onChange={(e) => set("smtpPassword", e.target.value)}
                    />
                  </div>
                </div>
              </div>
            )}

            {/* IMAP fields — shown for all providers */}
            <div className="space-y-3 border rounded-lg p-3 bg-muted/30">
              <div className="flex items-center justify-between">
                <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">IMAP — inbox reading</p>
                {/* It said IMAP was required for My Mailbox, which lists only
                    the Outlook mailboxes connected on Connected Accounts — IMAP
                    set here never appears there (tracker 2026-11-06, item 1). */}
                <span className="text-xs text-muted-foreground">Used to detect replies</span>
              </div>
              {form.provider === "outlook_oauth" && (
                <p className="text-xs text-blue-700 dark:text-blue-400 bg-blue-50 rounded px-2 py-1">
                  Office 365: host <strong>outlook.office365.com</strong>, port <strong>993</strong>, SSL on. Use an App Password if MFA is enabled.
                </p>
              )}

              <div className="grid grid-cols-3 gap-3">
                <div className="col-span-2 space-y-1.5">
                  <Label>IMAP host</Label>
                  <Input aria-label="IMAP host"
                    placeholder={IMAP_DEFAULTS[form.provider].host || "imap.example.com"}
                    value={form.imapHost}
                    onChange={(e) => set("imapHost", e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>Port</Label>
                  <Input aria-label="Port"
                    type="number"
                    placeholder="993"
                    value={form.imapPort}
                    onChange={(e) => set("imapPort", e.target.value)}
                  />
                </div>
              </div>
              <div className="flex items-center gap-2">
                <Switch
                  checked={form.imapSecure}
                  onCheckedChange={(v) => set("imapSecure", v)}
                  id="imapSecure"
                />
                <Label htmlFor="imapSecure">Use SSL/TLS (recommended — port 993)</Label>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label>IMAP username</Label>
                  <Input aria-label="IMAP username"
                    placeholder="you@company.com"
                    value={form.imapUsername}
                    onChange={(e) => set("imapUsername", e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>IMAP password / App password</Label>
                  <Input aria-label="IMAP password / App password"
                    type="password"
                    placeholder={editId ? "••••••• (unchanged)" : "App password"}
                    value={form.imapPassword}
                    onChange={(e) => set("imapPassword", e.target.value)}
                  />
                </div>
              </div>
            </div>

            {/* Limits */}
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label className="inline-flex items-center gap-1.5">Daily send limit<HelpTip id="sending.dailyLimit" /></Label>
                <Input aria-label="Daily send limit"
                  type="number"
                  placeholder="50"
                  value={form.dailySendLimit}
                  onChange={(e) => set("dailySendLimit", e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label>Warmup status</Label>
                <Select value={form.warmupStatus} onValueChange={(v) => set("warmupStatus", v as WarmupStatus)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="not_started">Not started</SelectItem>
                    <SelectItem value="in_progress">In progress</SelectItem>
                    <SelectItem value="complete">Complete</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            </>}
          </div>
        )}

        {/* Inline result of the last connection test — green if passed,
            red with the SMTP error if it failed. Sticky inside the dialog
            so it stays visible while the user reads / retries. */}
        {testResult && (
          <div
            className={`rounded-md border px-3 py-2 text-xs flex items-start gap-2 ${
              testResult.ok
                ? "border-emerald-300 bg-emerald-50 text-emerald-800"
                : "border-rose-300 bg-rose-50 text-rose-800"
            }`}
          >
            {testResult.ok ? (
              <CheckCircle2 className="size-3.5 mt-0.5 flex-shrink-0" />
            ) : (
              <AlertCircle className="size-3.5 mt-0.5 flex-shrink-0" />
            )}
            <span>{testResult.message}</span>
          </div>
        )}

        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose} disabled={isBusy}>Cancel</Button>
          {!sharedBy && <Button
            variant="outline"
            onClick={() => {
              setTestResult(null);
              testConfigMutation.mutate({
                editId: editId,
                provider: form.provider,
                smtpHost: form.smtpHost || undefined,
                smtpPort: form.smtpPort ? parseInt(form.smtpPort) : undefined,
                smtpUsername: form.smtpUsername || undefined,
                smtpPassword: form.smtpPassword || undefined,
                sesRegion: form.sesRegion || undefined,
                sendgridApiKey: form.sendgridApiKey || undefined,
              });
            }}
            disabled={
              isBusy ||
              testConfigMutation.isPending ||
              form.provider === "outlook_oauth"
            }
            title={
              form.provider === "outlook_oauth"
                ? "OAuth accounts are verified during the Microsoft sign-in flow"
                : isSendGrid
                  ? "Check the API key authenticates and has Mail Send permission"
                  : "Open a real SMTP connection with these credentials"
            }
          >
            {testConfigMutation.isPending ? (
              <RefreshCw className="w-3.5 h-3.5 mr-1.5 animate-spin" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5 mr-1.5" />
            )}
            {testConfigMutation.isPending ? "Testing…" : "Test connection"}
          </Button>}
          <Button onClick={handleSubmit} disabled={isBusy || !form.name || !form.fromEmail}>
            {isBusy ? "Saving..." : editId ? "Save changes" : "Connect account"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Account Card ─────────────────────────────────────────────────────────────

function AccountCard({ account, tier, onEdit }: { account: any; tier: ReputationTier | null; onEdit: (id: number) => void }) {
  const utils = trpc.useUtils();

  const testMutation = trpc.sendingAccounts.testConnection.useMutation({
    onSuccess: (r) => {
      utils.sendingAccounts.list.invalidate();
      if (r.ok) {
        toast.success("Connection verified");
      } else {
        toast.error(r.error ?? "Connection failed");
      }
    },
    onError: (e) => toast.error(e.message),
  });

  const toggleMutation = trpc.sendingAccounts.toggleEnabled.useMutation({
    onSuccess: () => utils.sendingAccounts.list.invalidate(),
    onError: (e) => toast.error("Failed to toggle account", { description: e.message }),
  });

  const deleteMutation = trpc.sendingAccounts.delete.useMutation({
    onSuccess: () => {
      utils.sendingAccounts.list.invalidate();
      toast.success(account.sharedBy ? `No longer using ${account.fromEmail}` : "Account removed");
    },
    onError: (e) => toast.error("Failed to remove account", { description: e.message }),
  });

  return (
    <Card className={`transition-all ${!account.enabled ? "opacity-60" : ""}`}>
      <CardContent className="p-2.5">
        <div className="flex items-center gap-2.5">
          {/* Provider icon */}
          <div
            className={`w-7 h-7 rounded-md flex items-center justify-center font-bold text-xs flex-shrink-0 ${PROVIDER_COLORS[account.provider as Provider]}`}
          >
            {PROVIDER_ICONS[account.provider as Provider]}
          </div>

          {/* Main info */}
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="font-medium text-sm truncate">{account.name}</span>
              <ConnectionBadge status={account.connectionStatus as ConnectionStatus} />
              <WarmupBadge status={account.warmupStatus as WarmupStatus} />
              <ReputationBadge tier={tier} />
              <SharedMark by={account.sharedBy} with={account.sharedWith} />
              {account.imapHost && (
                <Badge className="gap-1 bg-indigo-100 text-indigo-700 border-indigo-200 text-[10px] px-1.5 py-0">
                  IMAP
                </Badge>
              )}
            </div>
            <p
              className="text-[11px] text-muted-foreground truncate"
              title={
                (account.lastTestedAt
                  ? `Last tested ${new Date(account.lastTestedAt).toLocaleString()}`
                  : "Never tested") +
                (account.imapHost ? ` · IMAP ${account.imapHost}:${account.imapPort ?? 993}` : "")
              }
            >
              {account.fromEmail}
              {account.fromName ? ` · ${account.fromName}` : ""}
              {" · "}
              <span className="text-foreground/70">{PROVIDER_LABELS[account.provider as Provider]}</span>
            </p>

            {/* Usage bar */}
            <div className="mt-1">
              <UsageBar sent={account.sentToday ?? 0} limit={account.dailySendLimit} />
            </div>

            {/* Last test error only — last-tested moved to title tooltip above */}
            {account.connectionStatus === "error" && account.lastTestError && (
              <p className="text-[11px] text-red-600 dark:text-red-400 mt-1 flex items-center gap-1">
                <AlertCircle className="w-3 h-3 flex-shrink-0" />
                {account.lastTestError}
              </p>
            )}
          </div>

          {/* Actions */}
          <div className="flex items-center gap-1 flex-shrink-0">
            <Switch
              checked={account.enabled}
              onCheckedChange={(v) => toggleMutation.mutate({ id: account.id, enabled: v })}
              title={account.enabled ? "Disable account" : "Enable account"}
            />
            <Button
              size="icon"
              variant="ghost"
              className="h-6 w-6"
              title="Edit account"
              onClick={() => onEdit(account.id)}
            >
              <Pencil className="w-3 h-3" />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              className="h-6 w-6"
              title="Test connection"
              disabled={testMutation.isPending}
              onClick={() => testMutation.mutate({ id: account.id })}
            >
              <RefreshCw className={`w-3 h-3 ${testMutation.isPending ? "animate-spin" : ""}`} />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              className="h-6 w-6 text-destructive hover:text-destructive"
              title={account.sharedBy ? "Stop using this mailbox" : "Remove account"}
              onClick={() => {
                confirmAction(removeMailboxQuestion(account, "Remove"), () => {
                  deleteMutation.mutate({ id: account.id });
                });
              }}
            >
              <Trash2 className="w-3 h-3" />
            </Button>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

/**
 * SendGrid inbound replies (owner ask 2026-08-13): a SendGrid API key has no
 * mailbox, so replies used to need a human Reply-To inbox — which then
 * filled up. With a reply domain configured, every SendGrid send carries an
 * auto Reply-To at that domain, SendGrid Inbound Parse posts the replies to
 * Velocity, and they exist ONLY here: Unified Inbox, classification,
 * pause-on-reply — no human inbox anywhere in the loop.
 */
function InboundRepliesCard() {
  const cfg = trpc.sendingAccounts.getInboundReplyConfig.useQuery();
  const setDomain = trpc.sendingAccounts.setInboundReplyDomain.useMutation({
    onSuccess: (r) => {
      toast.success(r.replyAddress ? `Inbound replies enabled — campaign mail now replies to ${r.replyAddress}` : "Inbound reply routing disabled");
      cfg.refetch();
    },
    onError: (e) => toast.error(e.message),
  });
  const [domain, setDomainInput] = useState("");
  useEffect(() => { if (cfg.data) setDomainInput(cfg.data.domain ?? ""); }, [cfg.data]);
  const c = cfg.data;
  if (!c) return null;

  return (
    <Card>
      <CardContent className="p-4 space-y-3">
        <div className="flex items-center gap-2">
          <p className="text-sm font-medium">Inbound replies (SendGrid)</p>
          {c.configured
            ? <span className="text-[10px] rounded-full bg-emerald-100 text-emerald-700 px-2 py-0.5">active</span>
            : <span className="text-[10px] rounded-full bg-muted text-muted-foreground px-2 py-0.5">not configured</span>}
        </div>
        <p className="text-xs text-muted-foreground">
          Collect replies to SendGrid-sent campaigns inside Velocity only — no Reply-To inbox to
          fill up. Enter a subdomain you can add DNS records for (e.g. <code>reply.yourcompany.com</code>).
        </p>
        <div className="flex gap-2 max-w-xl">
          <Input aria-label="Reply subdomain"
            placeholder="reply.yourcompany.com"
            value={domain}
            onChange={(e) => setDomainInput(e.target.value)}
          />
          <Button size="sm" disabled={setDomain.isPending || !domain.trim()} onClick={() => setDomain.mutate({ domain: domain.trim() })}>
            {setDomain.isPending ? "Saving…" : c.configured ? "Update" : "Enable"}
          </Button>
          {c.configured && (
            <Button size="sm" variant="ghost" disabled={setDomain.isPending} onClick={() => { setDomain.mutate({ domain: null }); setDomainInput(""); }}>
              Disable
            </Button>
          )}
        </div>
        {c.configured && (
          <div className="rounded-md border bg-muted/30 p-3 text-xs space-y-1.5">
            <p><span className="font-medium">Reply address</span> (added automatically to every SendGrid send): <code className="break-all">{c.replyAddress}</code></p>
            <p className="font-medium pt-1">One-time setup, in this order:</p>
            <p>1. DNS: add an <code>MX</code> record for <code>{c.domain}</code> → <code>{c.mxTarget}</code> (priority 10).</p>
            <p>2. SendGrid → Settings → <span className="font-medium">Inbound Parse</span> → Add Host &amp; URL: host <code>{c.domain}</code>, URL <code className="break-all">{c.webhookUrl}</code>, and tick <span className="font-medium">“POST the raw, full MIME message”</span>.</p>
            <p className="text-muted-foreground">Replies then appear in the Unified Inbox, pause sequences, and notify you — without touching any real mailbox.</p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export default function SendingAccounts() {
  const [showForm, setShowForm] = useState(false);
  const [editId, setEditId] = useState<number | undefined>(undefined);
  const { data: accounts = [], isLoading } = trpc.sendingAccounts.list.useQuery();
  // Reputation is derived from email_log, not read off the account row — the
  // stored column had no writer and reported "Excellent" for every mailbox.
  const ratesQ = trpc.sendingAccounts.deliverability.useQuery();
  const tierOf = (id: number) => ratesQ.data?.rows.find((r) => r.accountId === id)?.tier ?? null;

  const connected = accounts.filter((a) => a.connectionStatus === "connected").length;
  const totalCapacity = accounts.reduce((s, a) => s + (a.enabled ? a.dailySendLimit : 0), 0);
  const sentToday = accounts.reduce((s, a) => s + (a.sentToday ?? 0), 0);

  function openAdd() {
    setEditId(undefined);
    setShowForm(true);
  }

  function openEdit(id: number) {
    setEditId(id);
    setShowForm(true);
  }

  function closeForm() {
    setShowForm(false);
    setEditId(undefined);
  }

  return (
    <Shell title="Sending Accounts">
      <div className="space-y-6">
        <PageHeader
          title="Sending Accounts" pageKey="sending-accounts"
          description="Connect and manage the email accounts used for outbound sending across sequences and campaigns. Monitor deliverability health, warm-up status, and daily send limits for each account."
        
        icon={<AtSign className="size-5" />}
      >
          <Button onClick={openAdd} className="gap-2">
            <Plus className="w-4 h-4" /> Connect account
          </Button>
        </PageHeader>
        <SubNav items={[
          { href: "/v2/settings/sender-pools", label: "Sender Pools", title: "Group sending accounts into pools for sequence load-balancing" },
          { href: "/v2/settings/deliverability", label: "Deliverability", title: "Domain health, warmup, bounce and spam monitoring across these accounts" },
          { href: "/v2/settings/connected-accounts", label: "Connected Accounts", title: "Connected mailboxes and calendars used for sync (read-side)" },
          { href: "/v2/settings/suppressions", label: "Suppressions", title: "Opt-outs and global suppression list — required for compliance" },
          { href: "/v2/settings/social-accounts", label: "Social Accounts", title: "Connect LinkedIn and messaging accounts for prospecting and DMs" },
        ]} />

        {/* Summary KPIs */}
        <div className="grid grid-cols-3 gap-4">
          <Card>
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground uppercase tracking-wide">Accounts</p>
              <p className="text-2xl font-bold mt-1">{accounts.length}</p>
              <p className="text-xs text-muted-foreground">{connected} connected</p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground uppercase tracking-wide">Daily capacity</p>
              <p className="text-2xl font-bold mt-1">{totalCapacity.toLocaleString()}</p>
              <p className="text-xs text-muted-foreground">emails / day</p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground uppercase tracking-wide">Sent today</p>
              <p className="text-2xl font-bold mt-1">{sentToday.toLocaleString()}</p>
              <p className="text-xs text-muted-foreground">
                {totalCapacity > 0 ? `${Math.round((sentToday / totalCapacity) * 100)}% of capacity` : "—"}
              </p>
            </CardContent>
          </Card>
        </div>

        {/* Account list */}
        {isLoading ? (
          <div className="space-y-3">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-24 bg-muted/40 rounded-lg animate-pulse" />
            ))}
          </div>
        ) : accounts.length === 0 ? (
          <Card>
            <CardContent className="py-16 flex flex-col items-center gap-3 text-center">
              <div className="w-12 h-12 rounded-full bg-muted flex items-center justify-center">
                <Mail className="w-6 h-6 text-muted-foreground" />
              </div>
              <div>
                <p className="font-medium">No sending accounts connected</p>
                <p className="text-sm text-muted-foreground mt-1">
                  Connect Gmail, Outlook, Amazon SES, or any SMTP provider to start sending.
                </p>
              </div>
              <Button onClick={openAdd} className="gap-2 mt-2">
                <Plus className="w-4 h-4" /> Connect your first account
              </Button>
            </CardContent>
          </Card>
        ) : (
          <div className="space-y-1.5">
            {accounts.map((a) => (
              <AccountCard key={a.id} account={a} tier={tierOf(a.id)} onEdit={openEdit} />
            ))}
          </div>
        )}

        {/* Inbound replies (SendGrid): replies collect in Velocity, no inbox */}
        <InboundRepliesCard />

        {/* Sender Pools CTA */}
        {accounts.length >= 2 && (
          <Card className="border-dashed">
            <CardContent className="p-4 flex items-center gap-3">
              <div className="w-9 h-9 rounded-lg bg-primary/10 flex items-center justify-center flex-shrink-0">
                <Zap className="w-4 h-4 text-primary" />
              </div>
              <div className="flex-1">
                <p className="text-sm font-medium">Create a Sender Pool</p>
                <p className="text-xs text-muted-foreground">
                  Spread campaign email across several accounts. Each email goes from the one that has sent the least today.
                </p>
              </div>
              <Button variant="outline" size="sm" className="gap-1 flex-shrink-0" asChild>
                <a href="/v2/settings/sender-pools">
                  Manage pools <ChevronRight className="w-3.5 h-3.5" />
                </a>
              </Button>
            </CardContent>
          </Card>
        )}
      </div>

      <AccountFormDialog open={showForm} onClose={closeForm} editId={editId} />
    </Shell>
  );
}
