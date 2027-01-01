import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, SelectField, Section, StatusPill, confirmAction, fmtDate } from "@/components/usip/Common";
import { EmptyState, PageHeader, Shell, SubNav } from "@/components/usip/Shell";
import { ColorAvatar } from "@/components/usip/ColorAvatar";
import { Link } from "wouter";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { ownedWorkNounPhrase, summariseReassigned, totalOwnedWork } from "@shared/ownedWork";
import { NEEDS_ADMIN, PERMISSION_KEYS, roleTemplate } from "@shared/permissions";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Switch } from "@/components/ui/switch";
import {
  CheckCircle2,
  Clock,
  Copy,
  KeyRound,
  Link2,
  LogIn,
  Mail,
  Pencil,
  RefreshCw,
  Shield,
  ShieldCheck,
  ShieldOff,
  Trash2,
  UserMinus,
  UserPlus,
  Users,
  XCircle, UsersRound
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { isAdminRole, rankOf, ROLES, type Role } from "@shared/roleRank";
import { inviteStateOf } from "@/lib/inviteState";
import { tablistProps, tabProps } from "@/lib/tabs";
import { inviteResult, roleLabel } from "@/lib/teamMessages";
import { FailedLoadsBanner } from "@/components/usip/QueryState";


function roleTone(r: Role) {
  return r === "super_admin" ? "danger" : r === "admin" ? "warning" : r === "manager" ? "info" : "muted";
}

type Tab = "members" | "login_history" | "links" | "settings";

/** Humanise milliseconds-until-expiry for the activation-link countdowns. */
function fmtCountdown(ms: number): string {
  if (ms <= 0) return "expired";
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${sec}s`;
  return `${sec}s`;
}

/** The switches a save didn't carry: flipped since it began, or flipped back. `fixed` ones are never sent. */
export function stillToSave(touched: Record<string, boolean>, now: Record<string, boolean>, sent: Record<string, unknown>, fixed: (key: string) => boolean): Record<string, boolean> {
  return Object.fromEntries(Object.keys(touched).filter((k) => touched[k] && !fixed(k) && now[k] !== sent[k]).map((k) => [k, true]));
}

export default function Team() {
  const { current } = useWorkspace();
  const myRole = (current?.role as Role) ?? "rep";
  const isAdmin = isAdminRole(myRole);

  const utils = trpc.useUtils();
  const { user } = useAuth();
  const { data, isLoading } = trpc.team.list.useQuery();

  /**
   * Who the reassign picker starts on: the admin doing the offboarding.
   *
   * The set of things a member can own has grown (leads, opportunities,
   * accounts, contacts, campaigns, sequences, assigned sequences, upcoming
   * meetings, unfinished tasks), so in practice ANY long-tenured member trips
   * the "choose someone to reassign to" gate. Landing on an empty picker every
   * time turns a safety rail into an obstacle, and the safest hands are the
   * ones already performing the action — an admin who wants somebody else
   * simply changes it.
   *
   * Returns null rather than the actor when the actor IS the target: the server
   * refuses `reassignToUserId === target.userId` outright, and pre-filling an
   * option the picker itself filters out would render as a blank select that
   * looks broken. (Self-deactivate and self-delete are refused anyway, so this
   * is belt-and-braces for a dialog that should not open.)
   */
  const defaultReassignFor = (target: any): number | null => {
    const me = user?.id ?? null;
    if (!me || (target && target.userId === me)) return null;
    const mine = (data ?? []).find((m: any) => m.userId === me);
    return mine && !mine.deactivatedAt ? me : null;
  };

  const [activeTab, setActiveTab] = useState<Tab>("members");
  const [filter, setFilter] = useState("");
  const [roleFilter, setRoleFilter] = useState<"all" | Role>("all");
  const [showInactive, setShowInactive] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());

  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteTab, setInviteTab] = useState<"email" | "link">("email");
  // Activation-link tab: chosen role + the generated single-use URL to copy.
  const [linkRole, setLinkRole] = useState<Role>("rep");
  const [activationUrl, setActivationUrl] = useState<string | null>(null);
  const [deactivateTarget, setDeactivateTarget] = useState<any | null>(null);
  const [reassignTo, setReassignTo] = useState<number | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<any | null>(null);
  const [deleteReassignTo, setDeleteReassignTo] = useState<number | null>(null);

  // Edit Member dialog
  const [editTarget, setEditTarget] = useState<any | null>(null);
  const [editName, setEditName] = useState("");
  const [editEmail, setEditEmail] = useState("");
  const [editTitle, setEditTitle] = useState("");
  const [editRole, setEditRole] = useState<Role>("rep");
  const [editQuota, setEditQuota] = useState("");
  const [editNotifEmail, setEditNotifEmail] = useState("");
  const [editDialogTab, setEditDialogTab] = useState<"profile" | "permissions" | "activity">("profile");
  // Local permissions state (feature -> granted)
  const [localPerms, setLocalPerms] = useState<Record<string, boolean>>({});
  const [permsDirty, setPermsDirty] = useState(false);
  /**
   * Which keys the admin actually touched in this dialog. `localPerms` holds
   * ONLY those keys — every other switch reads through to the EFFECTIVE map
   * (rows layered over role defaults) in getPermValue — because saving the map
   * wholesale would write six explicit override rows every time somebody
   * flipped one, freezing the member against any future change to the role
   * defaults. Only touched keys are sent.
   */
  const [permsTouched, setPermsTouched] = useState<Record<string, boolean>>({});

  // Set Password dialog
  const [pwTarget, setPwTarget] = useState<any | null>(null);
  const [pwValue, setPwValue] = useState("");
  const [pwConfirm, setPwConfirm] = useState("");

  // Login History
  const [historyTarget, setHistoryTarget] = useState<any | null>(null);
  const [historyOutcome, setHistoryOutcome] = useState<"" | "success" | "failed" | "expired_invite">("" );
  const [historyFrom, setHistoryFrom] = useState("");
  const [historyTo, setHistoryTo] = useState("");
  const hasFilters = !!historyOutcome || !!historyFrom || !!historyTo;

  const { data: loginHistoryData, isLoading: historyLoading } = trpc.team.getLoginHistoryFiltered.useQuery(
    {
      memberId: historyTarget?.memberId ?? 0,
      outcome: historyOutcome || undefined,
      from: historyFrom || undefined,
      to: historyTo || undefined,
    },
    { enabled: !!historyTarget }
  );

  // Invite expiry settings
  const [expiryDays, setExpiryDays] = useState<string>("7");
  const { data: wsSettings } = trpc.settings.get.useQuery(undefined, {
    onSuccess: (d: any) => {
      if (d?.inviteExpiryDays != null) setExpiryDays(String(d.inviteExpiryDays));
      else setExpiryDays("7");
    },
  } as any);

  const filtered = useMemo(() => {
    const rows = data ?? [];
    return rows.filter((r: any) => {
      if (!showInactive && r.deactivatedAt) return false;
      if (roleFilter !== "all" && r.role !== roleFilter) return false;
      if (filter) {
        const q = filter.toLowerCase();
        return (
          (r.name ?? "").toLowerCase().includes(q) ||
          (r.email ?? "").toLowerCase().includes(q) ||
          (r.title ?? "").toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [data, filter, roleFilter, showInactive]);

  const invite = trpc.team.invite.useMutation({
    onSuccess: (res) => {
      utils.team.list.invalidate();
      setInviteOpen(false);
      const shown = inviteResult(res);
      toast[shown.tone](shown.text);
    },
    onError: (e) => toast.error(e.message),
  });
  const createInviteLink = trpc.team.createInviteLink.useMutation({
    onSuccess: (res) => {
      setActivationUrl(res.url);
      navigator.clipboard?.writeText(res.url).catch(() => {});
      utils.team.listInviteLinks.invalidate();
      toast.success("Activation link generated & copied");
    },
    onError: (e) => toast.error(e.message),
  });
  // Active activation links + a ticking clock so the expiry countdowns update
  // live. Both are only active while the Links tab is open.
  const inviteLinks = trpc.team.listInviteLinks.useQuery(
    { origin: window.location.origin },
    { enabled: isAdmin && activeTab === "links", refetchInterval: 60_000 },
  );
  const revokeLink = trpc.team.revokeInviteLink.useMutation({
    onSuccess: () => { utils.team.listInviteLinks.invalidate(); toast.success("Activation link revoked"); },
    onError: (e) => toast.error(e.message),
  });
  const [nowTick, setNowTick] = useState(() => Date.now());
  useEffect(() => {
    if (activeTab !== "links") return;
    const t = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(t);
  }, [activeTab]);
  const changeRole = trpc.team.changeRole.useMutation({
    onSuccess: () => {
      utils.team.list.invalidate();
      toast.success("Role updated");
    },
    onError: (e) => toast.error(e.message),
  });
  const deactivate = trpc.team.deactivate.useMutation({
    onSuccess: (res) => {
      utils.team.list.invalidate();
      setDeactivateTarget(null);
      setReassignTo(null);
      toast.success(`Deactivated — reassigned ${totalOwnedWork(res.reassigned)} item(s): ${summariseReassigned(res.reassigned)}`);
    },
    onError: (e) => toast.error(e.message),
  });
  const reactivate = trpc.team.reactivate.useMutation({
    onSuccess: () => {
      utils.team.list.invalidate();
      toast.success("Reactivated");
    },
    onError: (e) => toast.error(e.message),
  });
  const del = trpc.team.delete.useMutation({
    onSuccess: (res) => {
      utils.team.list.invalidate();
      setDeleteTarget(null);
      setDeleteReassignTo(null);
      const moved = totalOwnedWork(res.reassigned);
      toast.success(
        res.deletedUser
          ? `Deleted — removed completely${moved ? `, reassigned ${moved} item(s)` : ""}`
          : `Removed from this workspace${moved ? `, reassigned ${moved} item(s)` : ""}`,
      );
    },
    onError: (e) => toast.error(e.message),
  });
  const bulkChange = trpc.team.bulkChangeRole.useMutation({
    onSuccess: () => {
      utils.team.list.invalidate();
      setSelected(new Set());
      toast.success("Roles updated");
    },
    onError: (e) => toast.error(e.message),
  });

  const [bulkDeactivateOpen, setBulkDeactivateOpen] = useState(false);
  const [bulkReassignTo, setBulkReassignTo] = useState<number | null>(null);
  const allActiveOthers = (data ?? []).filter((m: any) => !m.deactivatedAt);

  const bulkDeactivate = trpc.team.bulkDeactivate.useMutation({
    onSuccess: (res) => {
      utils.team.list.invalidate();
      setSelected(new Set());
      setBulkDeactivateOpen(false);
      setBulkReassignTo(null);
      toast.success(`Deactivated ${res.deactivated} member(s)${res.skipped ? `, skipped ${res.skipped}` : ""}`);
    },
    onError: (e) => toast.error(e.message),
  });

  const updateMember = trpc.team.updateMember.useMutation({
    onSuccess: () => {
      utils.team.list.invalidate();
      setEditTarget(null);
      toast.success("Member updated");
    },
    onError: (e) => toast.error(e.message),
  });

  const setPermissions = trpc.team.setPermissions.useMutation({
    onSuccess: (_r, sent) => {
      utils.team.getPermissions.invalidate({ memberId: sent.memberId });
      // usePermissions caches myPermissions for five minutes and does not
      // refetch on focus, so an admin who edits their OWN row keeps a stale
      // answer and the app keeps rendering controls it will now refuse — the
      // mystery-FORBIDDEN toast that hook exists to prevent. A no-op when the
      // edited member is somebody else.
      utils.team.myPermissions.invalidate();
      // What was flipped while this was on its way, or for another member, is still to be saved (2026-12-31).
      const now = sent.memberId === editTarget?.memberId ? stillToSave(permsTouched, localPerms, sent.permissions, adminOnlyHere) : permsTouched;
      setPermsTouched(now);
      setPermsDirty(Object.keys(now).length > 0);
      toast.success("Permissions saved");
    },
    onError: (e) => toast.error(e.message),
  });

  const { data: memberPerms, isLoading: permsLoading } = trpc.team.getPermissions.useQuery(
    { memberId: editTarget?.memberId ?? 0 },
    { enabled: !!editTarget && editDialogTab === "permissions" },
  );

  const { data: memberActivityLog, isLoading: activityLoading } = trpc.team.getMemberActivityLog.useQuery(
    { memberId: editTarget?.memberId ?? 0 },
    { enabled: !!editTarget && editDialogTab === "activity" },
  );

  /**
   * The keys come from @shared/permissions — the same list server/db.ts
   * resolves against. They used to be declared here and again on the server,
   * with nothing tying the two together; the descriptions are the only part
   * that is UI-only.
   *
   * "View all leads" is gone (G51, 2026-11-08): it restricted nothing, and a
   * switch that grants nothing is removed rather than labelled. See
   * shared/permissions.ts for how to bring it back with its enforcement.
   */
  const PERMISSION_DESCRIPTIONS: Record<string, { label: string; description: string }> = {
    export_data: { label: "Export data", description: "Can download report CSVs and the workspace data export" },
    manage_sequences: { label: "Manage sequences", description: "Can create, edit, fork, and delete email sequences (pausing a running sequence stays available to everyone)" },
    manage_integrations: { label: "Manage integrations", description: "Can connect, test and disconnect integrations" },
    access_billing: { label: "Access billing", description: "Can open Settings → Billing and credits" },
    manage_api_keys: { label: "Manage API keys", description: "Can add, share and remove the keys for AI, email checking and prospect sources" },
  };
  const PERMISSION_FEATURES: { key: string; label: string; description: string }[] =
    PERMISSION_KEYS.map((key) => ({ key, ...PERMISSION_DESCRIPTIONS[key] }));

  /**
   * "Apply template" = reset this member to what their ROLE already resolves
   * to on the server. Derived from the shared defaults rather than written out
   * here: the hand-written table disagreed with the server on four of the six
   * keys, so clicking "Rep" silently revoked manage_sequences, view_all_leads
   * and manage_integrations while presenting itself as the rep default.
   */
  function applyRoleTemplate(role: string) {
    const tpl = roleTemplate(isAdminRole(role));
    setLocalPerms(tpl);
    const touched: Record<string, boolean> = {};
    for (const k of PERMISSION_KEYS) touched[k] = true;
    setPermsTouched(touched);
    setPermsDirty(true);
  }

  /**
   * Only an admin ever passes these two, whatever the switch said: for a
   * manager or rep it is shown off and fixed, with the reason, instead of
   * moving and changing nothing (sweep 2026-12-12).
   */
  const adminOnlyHere = (key: string) => NEEDS_ADMIN.indexOf(key) !== -1 && !isAdminRole(editTarget?.role ?? "rep");

  function getPermValue(key: string): boolean {
    if (adminOnlyHere(key)) return false;
    // Every key falls through to the server's EFFECTIVE answer — rows layered
    // over the role defaults. Reading the raw rows here rendered every unset
    // key as off, so a new rep appeared fully restricted while the server
    // granted them three of the six.
    //
    // The fall-through in the DIRTY branch is the fix for the sibling bug
    // (2026-09-20): `localPerms` only ever holds the keys this dialog has
    // touched, so `localPerms[key] ?? false` made the other five switches snap
    // visibly to OFF the moment an admin flipped one, then snap back after the
    // save — a page contradicting itself across one click. It used to be seeded
    // from `effective` by an `onSuccess` on useQuery, which react-query v5
    // removed from useQuery (it survives only on useMutation), so that callback
    // never ran and the cast hiding it made the dead option look alive.
    if (permsDirty) return localPerms[key] ?? memberPerms?.effective?.[key] ?? false;
    return (memberPerms?.effective ?? localPerms)[key] ?? false;
  }

  function togglePerm(key: string, value: boolean) {
    setLocalPerms((prev) => ({ ...prev, [key]: value }));
    setPermsTouched((prev) => ({ ...prev, [key]: true }));
    setPermsDirty(true);
  }

  const setMemberPassword = trpc.team.setMemberPassword.useMutation({
    onSuccess: () => {
      setPwTarget(null);
      setPwValue("");
      setPwConfirm("");
      toast.success("Password updated successfully");
    },
    onError: (e) => toast.error(e.message),
  });

  // The way to put a new password on an account an admin may not set directly
  // (it also lives in another workspace, or the person hasn't accepted yet):
  // the link goes to the person's own inbox.
  const sendPasswordReset = trpc.team.sendPasswordReset.useMutation({
    onSuccess: () => {
      setPwTarget(null);
      setPwValue("");
      setPwConfirm("");
      toast.success("Password reset link sent to their email");
    },
    onError: (e) => toast.error(e.message),
  });

  // Reset 2FA (audit 2026-10-20, G15). The procedure existed and the 2FA
  // lock-out screen told people an admin could do this from here, but there
  // was no button: a member who lost their phone could not get back in.
  const resetMfa = trpc.team.resetMemberMfa.useMutation({
    onSuccess: () => {
      utils.team.list.invalidate();
      toast.success("2FA reset — they sign in with their password and set up an authenticator app again");
    },
    onError: (e) => toast.error(e.message),
  });

  // What happened, not what was asked for (audit 2026-10-20, G47).
  const resendInvitation = trpc.team.resendInvitation.useMutation({
    onSuccess: (res) => res.emailSent
      ? toast.success("Invitation re-sent")
      : toast.warning(`The invitation was renewed but the email didn't send: ${res.emailError ?? "unknown error"}. Use Copy link to share it.`),
    onError: (e) => toast.error(e.message),
  });

  const resendPasswordSetup = trpc.team.resendPasswordSetup.useMutation({
    onSuccess: (res) => res.emailSent
      ? toast.success("Password setup email sent")
      : toast.warning(`The password setup email didn't send: ${res.emailError ?? "unknown error"}.`),
    onError: (e) => toast.error(e.message),
  });

  const copyInviteLink = trpc.team.copyInviteLink.useMutation({
    onSuccess: (res) => {
      navigator.clipboard.writeText(res.url).then(() => {
        toast.success("Invite link copied to clipboard");
      }).catch(() => {
        toast.success(`Invite link: ${res.url}`);
      });
    },
    onError: (e) => toast.error(e.message),
  });

  const updateInviteExpiry = trpc.team.updateInviteExpiry.useMutation({
    onSuccess: () => {
      utils.settings.get.invalidate();
      toast.success("Invitation expiry updated");
    },
    onError: (e) => toast.error(e.message),
  });

  const pwMismatch = pwValue.length > 0 && pwConfirm.length > 0 && pwValue !== pwConfirm;
  const pwTooShort = pwValue.length > 0 && pwValue.length < 8;

  const canChange = (targetRole: Role, targetUserId: number) => {
    if (!isAdmin) return false;
    if (myRole === "super_admin") return true;
    if (targetUserId === (current as any)?.userId) return true;
    return rankOf(targetRole) < rankOf(myRole);
  };

  const toggleSelect = (id: number) => {
    setSelected((s) => {
      const n = new Set(s);
      n.has(id) ? n.delete(id) : n.add(id);
      return n;
    });
  };

  const activeOthers = (data ?? []).filter((m: any) => !m.deactivatedAt && m.userId !== deactivateTarget?.userId);

  const TABS: { id: Tab; label: string }[] = [
    { id: "members", label: "Members" },
    { id: "login_history", label: "Login History" },
    ...(isAdmin ? [{ id: "links" as Tab, label: "Activation Links" }] : []),
    ...(isAdmin ? [{ id: "settings" as Tab, label: "Settings" }] : []),
  ];

  function outcomeIcon(outcome: string) {
    if (outcome === "success") return <CheckCircle2 className="size-3.5 text-emerald-500" />;
    if (outcome === "failed") return <XCircle className="size-3.5 text-rose-500" />;
    return <Clock className="size-3.5 text-amber-500" />;
  }

  return (
    <Shell title="Team">
      <PageHeader title="Workspace team" description="Manage team members, roles, permissions, and workspace access controls. Invite new members, assign roles, view login history, and configure SSO and SCIM provisioning." pageKey="team"
        icon={<UsersRound className="size-5" />}
      >
        {isAdmin && (
          <Button onClick={() => { setInviteTab("email"); setLinkRole("rep"); setActivationUrl(null); setInviteOpen(true); }}>
            <UserPlus className="size-4" /> Invite
          </Button>
        )}
      </PageHeader>
      {/* A failed load says so instead of showing an empty page (audit X1.6). */}
      <div className="px-4 md:px-6 pt-2 empty:hidden"><FailedLoadsBanner /></div>
      <SubNav items={[
        { href: "/v2/settings/scim", label: "SCIM Provisioning", title: "Automated user provisioning via SCIM (Okta, Azure AD, etc.)" },
      ]} />

      {/* Tab bar */}
      <div {...tablistProps("Team sections")} className="px-6 border-b flex shrink-0 items-center gap-1">
        {TABS.map((t) => (
          <button {...tabProps(activeTab === t.id)}
            key={t.id}
            onClick={() => setActiveTab(t.id)}
            className={`px-3 py-2.5 text-sm font-medium border-b-2 transition-colors ${
              activeTab === t.id
                ? "border-primary text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* ── Members tab ── */}
      {activeTab === "members" && (
        <div className="p-4 md:p-5 space-y-4">
          {/* Filter bar */}
          <div className="flex items-center gap-2 flex-wrap">
            <Input aria-label="Search members"
              placeholder="Search name, email, title…"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              className="max-w-xs"
            />
            <div className="flex items-center gap-1 bg-secondary rounded-md p-0.5">
              {(["all", ...ROLES] as const).map((r) => (
                <button
                  key={r}
                  onClick={() => setRoleFilter(r)}
                  className={`px-2 py-1 text-xs rounded ${roleFilter === r ? "bg-card shadow-sm" : "text-muted-foreground"}`}
                >
                  {r}
                </button>
              ))}
            </div>
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground ml-1">
              <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} />
              Show deactivated
            </label>
            <div className="ml-auto text-xs text-muted-foreground">
              {filtered.length} of {data?.length ?? 0} members
            </div>
          </div>

          {/* Bulk bar */}
          {isAdmin && selected.size > 0 && (
            <div className="flex items-center gap-2 rounded-md border bg-card p-2">
              <Shield className="size-4 text-muted-foreground" />
              <div className="text-sm">{selected.size} selected</div>
              <div className="ml-auto flex items-center gap-1">
                <span className="text-xs text-muted-foreground mr-1">Change role to:</span>
                {ROLES.filter((r) => rankOf(r) <= rankOf(myRole)).map((r) => (
                  <Button
                    key={r}
                    size="sm"
                    variant="ghost"
                    onClick={() => confirmAction({ title: `Make ${selected.size} ${selected.size === 1 ? "member" : "members"} ${r}?`, description: "Their access changes as soon as they next load a page.", count: { n: selected.size, one: "member" }, consequence: { kind: "reversible", undo: "change their role back here" }, confirmLabel: `Make ${r}`, destructive: false }, () => bulkChange.mutate({ memberIds: Array.from(selected), role: r }))}
                  >
                    {r}
                  </Button>
                ))}
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-rose-600 dark:text-rose-400 hover:text-rose-800 dark:hover:text-rose-300"
                  onClick={() => {
                    /**
                     * Bulk has one more exclusion than the single dialogs: its
                     * picker hides anyone in the selection, so if the admin has
                     * ticked themselves (the server skips them, but the UI lets
                     * them tick it) a pre-filled actor would not be among the
                     * options and the select would render blank.
                     */
                    const fallback = defaultReassignFor(null);
                    const mine = (data ?? []).find((m: any) => m.userId === fallback);
                    setBulkReassignTo(mine && !selected.has(mine.memberId) ? fallback : null);
                    setBulkDeactivateOpen(true);
                  }}
                >
                  <UserMinus className="size-3.5" /> Deactivate
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
                  Clear
                </Button>
              </div>
            </div>
          )}

          <Section title={`Members (${filtered.length})`}>
            {isLoading ? (
              <div className="p-4 text-sm text-muted-foreground">Loading…</div>
            ) : filtered.length === 0 ? (
              <EmptyState icon={Users} title="No members match" />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="text-xs text-muted-foreground border-b">
                    <tr className="text-left">
                      {isAdmin && <th className="w-8 px-3 py-2" />}
                      <th className="px-3 py-2">Member</th>
                      <th className="px-3 py-2">Title</th>
                      <th className="px-3 py-2">Role</th>
                      {/* Who signs in with an authenticator (audit 2026-10-20, U21). */}
                      <th className="px-3 py-2">2FA</th>
                      <th className="px-3 py-2">Quota</th>
                      <th className="px-3 py-2">Last active</th>
                      <th className="px-3 py-2">Deactivated</th>
                      <th className="px-3 py-2">Status</th>
                      <th className="px-3 py-2 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map((m: any) => {
                      const isInactive = Boolean(m.deactivatedAt);
                      const editable = canChange(m.role, m.userId);
                      const inviteState = inviteStateOf(m);
                      const inviteOpen = inviteState === "pending" || inviteState === "expired";
                      // Joined, and has no password to sign in with: offer the setup email.
                      const missedPasswordStep = inviteState === "active" && !Number(m.hasPassword);
                      return (
                        <tr key={m.memberId} className={`border-b ${isInactive ? "opacity-60" : ""}`}>
                          {isAdmin && (
                            <td className="px-3 py-2">
                              <input aria-label="Select member"
                                type="checkbox"
                                checked={selected.has(m.memberId)}
                                onChange={() => toggleSelect(m.memberId)}
                                disabled={isInactive}
                              />
                            </td>
                          )}
                          <td className="px-3 py-2">
                            <div className="flex items-center gap-2 min-w-0">
                              {m.avatarUrl ? (
                                <div className="size-8 rounded-full flex items-center justify-center shrink-0 overflow-hidden">
                                  <img src={m.avatarUrl} alt="" className="size-8 object-cover" />
                                </div>
                              ) : (
                                <ColorAvatar name={m.name ?? m.email} size="size-8" />
                              )}
                              <div className="min-w-0">
                                <div className="font-medium truncate flex items-center gap-1.5">
                                  {m.name ?? m.email}
                                  {inviteState === "pending" && (
                                    <span className="inline-flex items-center gap-0.5 text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400">
                                      <Mail className="size-2.5" /> Pending
                                    </span>
                                  )}
                                  {inviteState === "expired" && (
                                    <span className="inline-flex items-center gap-0.5 text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-rose-100 text-rose-700 dark:bg-rose-900/30 dark:text-rose-400">
                                      <Clock className="size-2.5" /> Expired
                                    </span>
                                  )}
                                  {missedPasswordStep && (
                                    <span className="inline-flex items-center gap-0.5 text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400">
                                      <KeyRound className="size-2.5" /> No password
                                    </span>
                                  )}
                                </div>
                                <div className="text-xs text-muted-foreground truncate">{m.email}</div>
                              </div>
                            </div>
                          </td>
                          <td className="px-3 py-2 text-xs text-muted-foreground">{m.title ?? "—"}</td>
                          <td className="px-3 py-2">
                            {editable ? (
                              <select aria-label="Role"
                                className="text-xs border rounded-md px-1.5 py-1 bg-background"
                                value={m.role}
                                onChange={(e) => {
                                  // Confirmed first (audit 2026-10-20, G13/G47): a role is
                                  // what someone may see and do, and this changed it on
                                  // the first click. The select shows the stored role
                                  // until the change is confirmed and saved.
                                  const role = e.target.value as Role;
                                  confirmAction({
                                    title: `Make ${m.name ?? m.email ?? "this member"} ${roleLabel(role)}?`,
                                    description: `They are ${roleLabel(m.role)} now. The change applies at once, to everything they can see and do.`,
                                    confirmLabel: "Change role",
                                    destructive: false,
                                  }, () => changeRole.mutate({ memberId: m.memberId, role }));
                                }}
                              >
                                {ROLES.filter((r) => rankOf(r) <= rankOf(myRole) || r === m.role).map((r) => (
                                  <option key={r} value={r}>
                                    {r}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <StatusPill tone={roleTone(m.role)}>{m.role}</StatusPill>
                            )}
                          </td>
                          {/* The 2FA column (U21): the badge that sat by the name, plus
                              "Not set up", so an admin can see who "Require 2FA" would
                              block. Nothing for an invitation nobody has accepted. */}
                          <td className="px-3 py-2 text-xs" data-testid="member-mfa">
                            {Number(m.mfaEnabled) === 1 ? (
                              <span title="Signs in with an authenticator app" className="inline-flex items-center gap-0.5 text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400">
                                <ShieldCheck className="size-2.5" /> 2FA
                              </span>
                            ) : inviteState === "pending" || inviteState === "expired" ? (
                              <span className="text-muted-foreground">—</span>
                            ) : (
                              <span className="text-muted-foreground">Not set up</span>
                            )}
                          </td>
                          <td className="px-3 py-2 tabular-nums text-xs">
                            {m.quota ? `$${Number(m.quota).toLocaleString()}` : "—"}
                          </td>
                          <td className="px-3 py-2 text-xs text-muted-foreground">
                            {m.lastActiveAt ? fmtDate(m.lastActiveAt) : "—"}
                          </td>
                          <td className="px-3 py-2 text-xs text-muted-foreground">
                            {m.deactivatedAt ? fmtDate(m.deactivatedAt) : "—"}
                          </td>
                          <td className="px-3 py-2">
                            {inviteState === "deactivated" ? (
                              <StatusPill tone="muted">deactivated</StatusPill>
                            ) : inviteState === "active" ? (
                              <StatusPill tone="success">active</StatusPill>
                            ) : inviteState === "pending" ? (
                              <div className="space-y-0.5">
                                <StatusPill tone="warning">invited</StatusPill>
                                <div className="text-[11px] text-muted-foreground leading-tight">
                                  {m.invitedAt && <div>Sent {fmtDate(m.invitedAt)}</div>}
                                  {m.inviteExpiresAt ? <div>Expires {fmtDate(m.inviteExpiresAt)}</div> : <div>No expiry</div>}
                                </div>
                              </div>
                            ) : (
                              <div className="space-y-0.5">
                                <StatusPill tone="danger">invite expired</StatusPill>
                                <div className="text-[11px] text-muted-foreground leading-tight">
                                  {m.invitedAt && <div>Sent {fmtDate(m.invitedAt)}</div>}
                                  {m.inviteExpiresAt && <div>Expired {fmtDate(m.inviteExpiresAt)}</div>}
                                </div>
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-2 text-right">
                            {isAdmin && (
                              <div className="flex items-center gap-1 justify-end flex-wrap">
                                {isInactive ? (
                                  <>
                                    <Button
                                      size="sm"
                                      variant="ghost"
                                      onClick={() => reactivate.mutate({ memberId: m.memberId })}
                                    >
                                      Reactivate
                                    </Button>
                                    {editable && (
                                      <Button
                                        size="sm"
                                        variant="ghost"
                                        className="text-rose-600 dark:text-rose-400"
                                        title="Permanently delete — as if never invited"
                                        onClick={() => { setDeleteTarget(m); setDeleteReassignTo(defaultReassignFor(m)); }}
                                      >
                                        <Trash2 className="size-3.5" /> Delete
                                      </Button>
                                    )}
                                  </>
                                ) : (
                                  <>
                                    {editable && (
                                      <Button
                                        size="sm"
                                        variant="ghost"
                                        title="Edit member"
                                        onClick={() => {
                                          setEditTarget(m);
                                          setEditName(m.name ?? "");
                                          setEditEmail(m.email ?? "");
                                          setEditTitle(m.title ?? "");
                                          setEditRole(m.role as Role);
                                          setEditQuota(m.quota ? String(m.quota) : "");
                                          setEditNotifEmail(m.notifEmail ?? "");
                                        }}
                                      >
                                        <Pencil className="size-3.5" />
                                        <span className="hidden sm:inline ml-1">Edit</span>
                                      </Button>
                                    )}
                                    {editable && !inviteOpen && (
                                      <Button
                                        size="sm"
                                        variant="ghost"
                                        title="Set password"
                                        onClick={() => { setPwTarget(m); setPwValue(""); setPwConfirm(""); }}
                                      >
                                        <KeyRound className="size-3.5" />
                                        <span className="hidden sm:inline ml-1">Set Password</span>
                                      </Button>
                                    )}
                                    {inviteOpen && editable && (
                                      <>
                                        <Button
                                          size="sm"
                                          variant="ghost"
                                          title="Resend invitation email"
                                          disabled={resendInvitation.isPending}
                                          onClick={() => resendInvitation.mutate({ memberId: m.memberId, origin: window.location.origin })}
                                        >
                                          <RefreshCw className="size-3.5" />
                                          <span className="hidden sm:inline ml-1">Resend</span>
                                        </Button>
                                        <Button
                                          size="sm"
                                          variant="ghost"
                                          title="Copy invite link"
                                          disabled={copyInviteLink.isPending}
                                          onClick={() => copyInviteLink.mutate({ memberId: m.memberId, origin: window.location.origin })}
                                        >
                                          <Link2 className="size-3.5" />
                                          <span className="hidden sm:inline ml-1">Copy Link</span>
                                        </Button>
                                      </>
                                    )}
                                    {missedPasswordStep && editable && (
                                      <Button
                                        size="sm"
                                        variant="ghost"
                                        title="Send password setup email"
                                        disabled={resendPasswordSetup.isPending}
                                        onClick={() => resendPasswordSetup.mutate({ memberId: m.memberId })}
                                      >
                                        <Mail className="size-3.5" />
                                        <span className="hidden sm:inline ml-1">Send Password Setup</span>
                                      </Button>
                                    )}
                                    {editable && Number(m.mfaEnabled) === 1 && (
                                      <Button
                                        size="sm"
                                        variant="ghost"
                                        title="Reset two-factor sign-in"
                                        disabled={resetMfa.isPending}
                                        onClick={() => confirmAction({
                                          title: `Reset 2FA for ${m.name ?? m.email}?`,
                                          description: "Their authenticator app stops working for Velocity and they are signed out everywhere, Claude included. They sign in with their password, and set up an app again if this workspace requires one.",
                                          confirmLabel: "Reset 2FA",
                                        }, () => resetMfa.mutate({ memberId: m.memberId }))}
                                      >
                                        <ShieldOff className="size-3.5" />
                                        <span className="hidden sm:inline ml-1">Reset 2FA</span>
                                      </Button>
                                    )}
                                    <Button
                                      size="sm"
                                      variant="ghost"
                                      title="View login history"
                                      onClick={() => { setHistoryTarget(m); setActiveTab("login_history"); }}
                                    >
                                      <LogIn className="size-3.5" />
                                    </Button>
                                    {editable && (
                                      <Button
                                        size="sm"
                                        variant="ghost"
                                        className="text-rose-600 dark:text-rose-400"
                                        onClick={() => { setDeactivateTarget(m); setReassignTo(defaultReassignFor(m)); }}
                                      >
                                        <UserMinus className="size-3.5" /> Deactivate
                                      </Button>
                                    )}
                                    {editable && (
                                      <Button
                                        size="sm"
                                        variant="ghost"
                                        className="text-rose-600 dark:text-rose-400"
                                        title={inviteOpen
                                          ? "Permanently delete this invitation — as if never sent"
                                          : "Permanently delete this member — as if never invited"}
                                        onClick={() => { setDeleteTarget(m); setDeleteReassignTo(defaultReassignFor(m)); }}
                                      >
                                        <Trash2 className="size-3.5" /> Delete
                                      </Button>
                                    )}
                                  </>
                                )}
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Section>
        </div>
      )}

      {/* ── Login History tab ── */}
      {activeTab === "login_history" && (
        <div className="p-4 md:p-5 space-y-4">
          {/* Filter bar */}
          <div className="flex flex-wrap items-end gap-3 rounded-xl border bg-card p-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">Member</label>
              <div className="flex items-center gap-1">
                <span className="text-sm">
                  {historyTarget ? (historyTarget.name ?? historyTarget.email) : <span className="text-muted-foreground italic">All members</span>}
                </span>
                {historyTarget && (
                  <Button aria-label="Clear member filter" size="sm" variant="ghost" className="h-6 px-1.5 text-xs" onClick={() => setHistoryTarget(null)}>
                    ✕
                  </Button>
                )}
              </div>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">Outcome</label>
              <select aria-label="Outcome"
                className="h-8 rounded-md border bg-background px-2 text-sm"
                value={historyOutcome}
                onChange={(e) => setHistoryOutcome(e.target.value as any)}
              >
                <option value="">All outcomes</option>
                <option value="success">Success</option>
                <option value="failed">Failed</option>
                <option value="expired_invite">Expired invite</option>
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">From</label>
              <Input aria-label="From"
                type="date"
                className="h-8 w-36 text-sm"
                value={historyFrom}
                onChange={(e) => setHistoryFrom(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">To</label>
              <Input aria-label="To"
                type="date"
                className="h-8 w-36 text-sm"
                value={historyTo}
                onChange={(e) => setHistoryTo(e.target.value)}
              />
            </div>
            {(hasFilters || historyTarget) && (
              <Button
                size="sm"
                variant="ghost"
                className="self-end"
                onClick={() => {
                  setHistoryOutcome("");
                  setHistoryFrom("");
                  setHistoryTo("");
                  setHistoryTarget(null);
                }}
              >
                Clear all
              </Button>
            )}
          </div>
          <Section title="Sign-in events">
            {historyLoading ? (
              <div className="p-4 text-sm text-muted-foreground">Loading…</div>
            ) : !historyTarget ? (
              <EmptyState icon={LogIn} title="Select a member to view their login history" description="Click the login history icon on any member row." />
            ) : !loginHistoryData || loginHistoryData.length === 0 ? (
              <EmptyState icon={LogIn} title="No login events found" description="This member has not signed in yet." />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="text-xs text-muted-foreground border-b">
                    <tr className="text-left">
                      <th className="px-3 py-2">Date / Time</th>
                      <th className="px-3 py-2">Outcome</th>
                      <th className="px-3 py-2">IP Address</th>
                      <th className="px-3 py-2">User Agent</th>
                    </tr>
                  </thead>
                  <tbody>
                    {loginHistoryData.map((row: any) => (
                      <tr key={row.id} className="border-b">
                        <td className="px-3 py-2 text-xs tabular-nums whitespace-nowrap">
                          {new Date(row.createdAt).toLocaleString()}
                        </td>
                        <td className="px-3 py-2">
                          <div className="flex items-center gap-1.5">
                            {outcomeIcon(row.outcome)}
                            <span className={`text-xs font-medium ${
                              row.outcome === "success" ? "text-emerald-700 dark:text-emerald-400" :
                              row.outcome === "failed" ? "text-rose-600 dark:text-rose-400" : "text-amber-700 dark:text-amber-400"
                            }`}>
                              {row.outcome}
                            </span>
                          </div>
                        </td>
                        <td className="px-3 py-2 text-xs text-muted-foreground font-mono">
                          {row.ipAddress || "—"}
                        </td>
                        <td className="px-3 py-2 text-xs text-muted-foreground max-w-xs truncate" title={row.userAgent}>
                          {row.userAgent || "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Section>
        </div>
      )}

      {/* ── Activation Links tab ── */}
      {activeTab === "links" && isAdmin && (
        <div className="p-4 md:p-5 space-y-4">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div>
              <h2 className="text-sm font-semibold">Active activation links</h2>
              <p className="text-xs text-muted-foreground">
                Single-use links that let someone self-register into this workspace. They drop off this list once used, revoked, or expired.
              </p>
            </div>
            <Button size="sm" onClick={() => { setInviteTab("link"); setLinkRole("rep"); setActivationUrl(null); setInviteOpen(true); }}>
              <Link2 className="size-3.5" /> New link
            </Button>
          </div>

          {inviteLinks.isLoading ? (
            <div className="text-sm text-muted-foreground py-10 text-center">Loading…</div>
          ) : !inviteLinks.data || inviteLinks.data.length === 0 ? (
            <EmptyState
              icon={Link2}
              title="No active activation links"
              description="Generate one from the Invite dialog's “Activation link” tab — it'll appear here with a live expiry countdown."
            />
          ) : (
            <div className="overflow-x-auto rounded-lg border">
              <table className="w-full text-sm">
                <thead className="text-xs text-muted-foreground border-b bg-muted/30">
                  <tr className="text-left">
                    <th className="px-3 py-2">Role</th>
                    <th className="px-3 py-2">Created</th>
                    <th className="px-3 py-2">Created by</th>
                    <th className="px-3 py-2">Expires in</th>
                    <th className="px-3 py-2 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {inviteLinks.data.map((lnk: any) => {
                    const remaining = lnk.expiresAt ? new Date(lnk.expiresAt).getTime() - nowTick : null;
                    const tone =
                      remaining === null ? "text-muted-foreground"
                      : remaining < 3_600_000 ? "text-rose-600 dark:text-rose-400"
                      : remaining < 86_400_000 ? "text-amber-700 dark:text-amber-400"
                      : "text-emerald-700 dark:text-emerald-400";
                    return (
                      <tr key={lnk.id} className="border-b last:border-0">
                        <td className="px-3 py-2"><StatusPill tone={roleTone(lnk.role)}>{lnk.role}</StatusPill></td>
                        <td className="px-3 py-2 text-xs text-muted-foreground whitespace-nowrap">{fmtDate(lnk.createdAt)}</td>
                        <td className="px-3 py-2 text-xs text-muted-foreground">{lnk.createdBy}</td>
                        <td className="px-3 py-2">
                          {remaining === null ? (
                            <StatusPill tone="muted">Never expires</StatusPill>
                          ) : (
                            <span className={`inline-flex items-center gap-1 text-xs font-medium tabular-nums ${tone}`}>
                              <Clock className="size-3.5" /> {fmtCountdown(remaining)}
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2">
                          <div className="flex items-center gap-1 justify-end">
                            <Button
                              size="sm"
                              variant="ghost"
                              title="Copy link"
                              onClick={() => navigator.clipboard?.writeText(lnk.url).then(() => toast.success("Copied")).catch(() => toast.success(lnk.url))}
                            >
                              <Copy className="size-3.5" /> <span className="hidden sm:inline ml-1">Copy</span>
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              className="text-rose-600 dark:text-rose-400"
                              title="Revoke this link"
                              disabled={revokeLink.isPending}
                              onClick={() => confirmAction({ title: "Revoke this invite link?", consequence: { kind: "access", who: "Anyone holding this link" }, confirmLabel: "Revoke" }, () => revokeLink.mutate({ id: lnk.id }))}
                            >
                              <Trash2 className="size-3.5" /> <span className="hidden sm:inline ml-1">Revoke</span>
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ── Settings tab ── */}
      {activeTab === "settings" && isAdmin && (
        <div className="p-4 md:p-5 max-w-lg space-y-6">
          <Section title="Invitation expiry">
            <div className="p-4 space-y-4">
              <p className="text-sm text-muted-foreground">
                Pending invitations will automatically expire after the configured number of days. Set to <strong>0</strong> to disable expiry (invitations never expire).
              </p>
              <div className="flex items-end gap-3">
                <div className="space-y-1 flex-1">
                  <Label htmlFor="expiry-days">Expiry (days)</Label>
                  <Input
                    id="expiry-days"
                    type="number"
                    min={0}
                    max={365}
                    placeholder="7"
                    value={expiryDays}
                    onChange={(e) => setExpiryDays(e.target.value)}
                    className="max-w-xs"
                  />
                  <p className="text-xs text-muted-foreground">
                    Current: {wsSettings && (wsSettings as any).inviteExpiryDays != null
                      ? (Number((wsSettings as any).inviteExpiryDays) === 0 ? "never expire" : `${(wsSettings as any).inviteExpiryDays} days`)
                      : "7 days (default)"}
                  </p>
                </div>
                <Button
                  disabled={updateInviteExpiry.isPending || expiryDays === ""}
                  onClick={() => {
                    const days = parseInt(expiryDays, 10);
                    if (isNaN(days) || days < 0 || days > 365) {
                      toast.error("Enter a number between 0 and 365");
                      return;
                    }
                    updateInviteExpiry.mutate({ days });
                  }}
                >
                  {updateInviteExpiry.isPending ? "Saving…" : "Save"}
                </Button>
              </div>
            </div>
          </Section>
        </div>
      )}

      {/* Edit Member dialog — 3-tab layout */}
      <Dialog open={!!editTarget} onOpenChange={(v) => { if (!v) { setEditTarget(null); setEditDialogTab("profile"); setPermsDirty(false); setPermsTouched({}); } }}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Edit member — {editTarget?.name ?? editTarget?.email}</DialogTitle>
          </DialogHeader>

          <Tabs value={editDialogTab} onValueChange={(v) => setEditDialogTab(v as any)} className="gap-0">
            <TabsList className="w-full mb-4">
              <TabsTrigger value="profile" className="flex-1">Profile</TabsTrigger>
              <TabsTrigger value="permissions" className="flex-1">Permissions</TabsTrigger>
              <TabsTrigger value="activity" className="flex-1">Activity Log</TabsTrigger>
            </TabsList>

            {/* ── Profile tab ── */}
            <TabsContent value="profile">
              <div className="space-y-4 py-1">
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label htmlFor="edit-name">Full name</Label>
                    <Input id="edit-name" value={editName} onChange={(e) => setEditName(e.target.value)} placeholder="Jane Doe" />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="edit-email">Login email</Label>
                    <Input id="edit-email" type="email" value={editEmail} onChange={(e) => setEditEmail(e.target.value)} placeholder="jane@acme.com" />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label htmlFor="edit-title">Title</Label>
                    <Input id="edit-title" value={editTitle} onChange={(e) => setEditTitle(e.target.value)} placeholder="Account Executive" />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="edit-role">Role</Label>
                    <select
                      id="edit-role"
                      className="w-full border rounded-md px-2 py-1.5 text-sm bg-background"
                      value={editRole}
                      onChange={(e) => setEditRole(e.target.value as Role)}
                    >
                      {ROLES.filter((r) => rankOf(r) <= rankOf(myRole) || r === editTarget?.role).map((r) => (
                        <option key={r} value={r}>{r}</option>
                      ))}
                    </select>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label htmlFor="edit-quota">Annual quota ($)</Label>
                    <Input id="edit-quota" type="number" min={0} value={editQuota} onChange={(e) => setEditQuota(e.target.value)} placeholder="250000" />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="edit-notif">Notification email</Label>
                    <Input id="edit-notif" type="email" value={editNotifEmail} onChange={(e) => setEditNotifEmail(e.target.value)} placeholder="Same as login email" />
                    <p className="text-xs text-muted-foreground">Leave blank to use login email.</p>
                  </div>
                </div>
              </div>
            </TabsContent>

            {/* ── Permissions tab ── */}
            <TabsContent value="permissions">
              <div className="py-1">
                {permsLoading ? (
                  <div className="py-6 text-sm text-center text-muted-foreground">Loading permissions…</div>
                ) : (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between mb-3">
                      <p className="text-xs text-muted-foreground">
                        Feature-level overrides for this member. Each switch shows the EFFECTIVE answer — what the server would say today — and an override you set here wins over the role default in both directions.
                      </p>
                      <div className="flex items-center gap-1.5 ml-3 shrink-0">
                        <span className="text-xs text-muted-foreground">Apply template:</span>
                        {(["rep", "manager", "admin", "super_admin"] as const).map((r) => (
                          <button
                            key={r}
                            type="button"
                            className="text-[10px] px-2 py-0.5 rounded-md border border-border hover:bg-muted transition-colors font-medium"
                            onClick={() => applyRoleTemplate(r)}
                            title={`Apply ${r} permission preset`}
                          >
                            {r === "super_admin" ? "SA" : r === "admin" ? "Admin" : r === "manager" ? "Mgr" : "Rep"}
                          </button>
                        ))}
                      </div>
                    </div>
                    {PERMISSION_FEATURES.map(({ key, label, description }) => (
                      <div key={key} className="flex items-center justify-between rounded-md px-3 py-2.5 hover:bg-muted/50 transition-colors">
                        <div className="space-y-0.5">
                          <div className="text-sm font-medium">{label}</div>
                          <div className="text-xs text-muted-foreground">{description}</div>
                          {adminOnlyHere(key) && (
                            <div className="text-xs text-muted-foreground">Only an admin can do this. Make them an admin to allow it.</div>
                          )}
                        </div>
                        <Switch aria-label={label}
                          disabled={adminOnlyHere(key)}
                          checked={getPermValue(key)}
                          onCheckedChange={(v) => togglePerm(key, v)}
                        />
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </TabsContent>

            {/* ── Activity Log tab ── */}
            <TabsContent value="activity">
              <div className="py-1">
                {activityLoading ? (
                  <div className="py-6 text-sm text-center text-muted-foreground">Loading activity…</div>
                ) : !memberActivityLog || memberActivityLog.length === 0 ? (
                  <div className="py-8 text-center">
                    <LogIn className="size-8 mx-auto text-muted-foreground/40 mb-2" />
                    <p className="text-sm text-muted-foreground">No activity recorded for this member yet.</p>
                  </div>
                ) : (
                  <div className="overflow-y-auto max-h-72 rounded-md border">
                    <table className="w-full text-xs">
                      <thead className="text-muted-foreground border-b sticky top-0 bg-card">
                        <tr className="text-left">
                          <th className="px-3 py-2">Date</th>
                          <th className="px-3 py-2">Action</th>
                          <th className="px-3 py-2">Entity</th>
                          <th className="px-3 py-2">Details</th>
                        </tr>
                      </thead>
                      <tbody>
                        {memberActivityLog.map((row: any) => (
                          <tr key={row.id} className="border-b last:border-0">
                            <td className="px-3 py-2 whitespace-nowrap tabular-nums">
                              {new Date(row.createdAt).toLocaleString()}
                            </td>
                            <td className="px-3 py-2">
                              <span className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium ${
                                row.action === "login" ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400" :
                                row.action === "update" ? "bg-sky-100 text-sky-700 dark:bg-sky-900/30 dark:text-sky-400" :
                                row.action === "delete" ? "bg-rose-100 text-rose-700 dark:bg-rose-900/30 dark:text-rose-400" :
                                "bg-muted text-muted-foreground"
                              }`}>
                                {row.action}
                              </span>
                            </td>
                            <td className="px-3 py-2 text-muted-foreground">{row.entityType ?? "—"}</td>
                            <td className="px-3 py-2 text-muted-foreground max-w-[180px] truncate" title={JSON.stringify(row.after ?? row.before ?? {})}>
                              {row.after ? Object.keys(row.after as object).join(", ") : "—"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </TabsContent>
          </Tabs>

          <DialogFooter className="flex items-center justify-between gap-2 flex-wrap">
            {/* Deactivate button — only for active members */}
            {editTarget && !editTarget.deactivatedAt && canChange(editTarget.role, editTarget.userId) && (
              <Button
                variant="ghost"
                className="text-rose-600 dark:text-rose-400 hover:text-rose-800 dark:hover:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/30 mr-auto"
                onClick={() => {
                  setEditTarget(null);
                  setDeactivateTarget(editTarget);
                  setReassignTo(defaultReassignFor(editTarget));
                }}
              >
                <UserMinus className="size-4" /> Deactivate user
              </Button>
            )}
            <div className="flex items-center gap-2">
              <Button variant="ghost" onClick={() => { setEditTarget(null); setEditDialogTab("profile"); setPermsDirty(false); setPermsTouched({}); }}>Cancel</Button>
              {editDialogTab === "profile" && (
                <Button
                  disabled={updateMember.isPending}
                  onClick={() => {
                    if (!editTarget) return;
                    updateMember.mutate({
                      memberId: editTarget.memberId,
                      name: editName.trim() || undefined,
                      email: editEmail.trim() || undefined,
                      title: editTitle.trim() || null,
                      role: editRole,
                      quota: editQuota ? Number(editQuota) : null,
                      notifEmail: editNotifEmail.trim() || null,
                    });
                  }}
                >
                  <Pencil className="size-4" />
                  {updateMember.isPending ? "Saving…" : "Save changes"}
                </Button>
              )}
              {editDialogTab === "permissions" && (
                <Button
                  disabled={!permsDirty || setPermissions.isPending}
                  onClick={() => {
                    if (!editTarget) return;
                    const changed: Record<string, boolean> = {};
                    for (const k of PERMISSION_KEYS) {
                      if (permsTouched[k] && !adminOnlyHere(k)) changed[k] = localPerms[k] ?? false;
                    }
                    setPermissions.mutate({ memberId: editTarget.memberId, permissions: changed });
                  }}
                >
                  {setPermissions.isPending ? "Saving…" : "Save permissions"}
                </Button>
              )}
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Invite dialog — Email invite + Activation link tabs */}
      <Dialog open={inviteOpen} onOpenChange={setInviteOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Invite member</DialogTitle>
          </DialogHeader>
          <Tabs value={inviteTab} onValueChange={(v) => setInviteTab(v as "email" | "link")}>
            <TabsList className="grid w-full grid-cols-2">
              <TabsTrigger value="email">Email invite</TabsTrigger>
              <TabsTrigger value="link">Activation link</TabsTrigger>
            </TabsList>

            {/* ── Email invite ── */}
            <TabsContent value="email" className="mt-4">
              <form
                className="space-y-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  const f = new FormData(e.currentTarget);
                  const quotaStr = String(f.get("quota") ?? "").trim();
                  invite.mutate({
                    email: String(f.get("email") ?? "").trim(),
                    name: String(f.get("name") ?? "").trim() || undefined,
                    role: (f.get("role") as Role) ?? "rep",
                    title: String(f.get("title") ?? "").trim() || undefined,
                    quota: quotaStr ? Number(quotaStr) : undefined,
                    origin: window.location.origin,
                  });
                }}
              >
                <Field name="email" label="Work email" type="email" required placeholder="sam@acme.com" />
                <Field name="name" label="Full name (optional)" />
                <Field name="title" label="Title (optional)" placeholder="Account Executive" />
                <SelectField
                  name="role"
                  label="Role"
                  defaultValue="rep"
                  options={ROLES.filter((r) => rankOf(r) <= rankOf(myRole)).map((r) => ({ value: r, label: r }))}
                />
                <Field name="quota" label="Annual quota (optional)" type="money" placeholder="250000" />
                <DialogFooter>
                  <Button type="button" variant="ghost" onClick={() => setInviteOpen(false)}>Cancel</Button>
                  <Button type="submit" disabled={invite.isPending}>
                    {invite.isPending ? "Sending…" : "Send invite"}
                  </Button>
                </DialogFooter>
              </form>
            </TabsContent>

            {/* ── Activation link (email-less, role-only) ── */}
            <TabsContent value="link" className="mt-4 space-y-3">
              <p className="text-sm text-muted-foreground">
                Generate a link that lets someone register their own email &amp; password and join as the
                role you pick — no email required. It's <strong>single-use</strong> and expires per your
                invite-expiry setting.
              </p>
              <div className="space-y-1">
                <Label htmlFor="link-role">Role</Label>
                <select
                  id="link-role"
                  className="w-full text-sm rounded-md border bg-background px-3 py-2 h-10"
                  value={linkRole}
                  onChange={(e) => { setLinkRole(e.target.value as Role); setActivationUrl(null); }}
                >
                  {ROLES.filter((r) => rankOf(r) <= rankOf(myRole)).map((r) => (
                    <option key={r} value={r}>{r}</option>
                  ))}
                </select>
              </div>

              {activationUrl && (
                <div className="space-y-2 rounded-md border bg-muted/30 p-3">
                  <div className="text-xs font-medium text-emerald-700 dark:text-emerald-400 flex items-center gap-1">
                    <CheckCircle2 className="size-3.5" /> Link generated &amp; copied
                  </div>
                  <div className="flex items-center gap-2">
                    <Input aria-label="Activation link" readOnly value={activationUrl} onFocus={(e) => e.currentTarget.select()} className="font-mono text-xs" />
                    <Button
                      size="sm"
                      variant="outline"
                      className="shrink-0"
                      onClick={() => navigator.clipboard?.writeText(activationUrl).then(() => toast.success("Copied")).catch(() => toast.success(activationUrl))}
                    >
                      <Copy className="size-3.5" /> Copy
                    </Button>
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    Treat it like a password — anyone with it can join as <strong>{linkRole}</strong> until it's used or expires.
                  </p>
                </div>
              )}

              <DialogFooter>
                <Button type="button" variant="ghost" onClick={() => setInviteOpen(false)}>Close</Button>
                <Button
                  onClick={() => createInviteLink.mutate({ role: linkRole, origin: window.location.origin })}
                  disabled={createInviteLink.isPending}
                >
                  <Link2 className="size-4 mr-1" />
                  {createInviteLink.isPending ? "Generating…" : activationUrl ? "Generate new link" : "Generate link"}
                </Button>
              </DialogFooter>
            </TabsContent>
          </Tabs>
        </DialogContent>
      </Dialog>

      {/* Set Password dialog */}
      <Dialog open={!!pwTarget} onOpenChange={(v) => { if (!v) { setPwTarget(null); setPwValue(""); setPwConfirm(""); } }}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Set password — {pwTarget?.name ?? pwTarget?.email}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <p className="text-sm text-muted-foreground">
              Set a local password for this member. They can use it to sign in directly if your workspace supports password-based login.
              If their account also belongs to another workspace, you can only send them a reset link — they choose the password.
            </p>
            <div className="space-y-1">
              <Label htmlFor="pw-new">New password</Label>
              <Input
                id="pw-new"
                type="password"
                placeholder="Min. 8 characters"
                value={pwValue}
                onChange={(e) => setPwValue(e.target.value)}
                autoComplete="new-password"
              />
              {pwTooShort && <p className="text-xs text-rose-600 dark:text-rose-400">Password must be at least 8 characters.</p>}
            </div>
            <div className="space-y-1">
              <Label htmlFor="pw-confirm">Confirm password</Label>
              <Input
                id="pw-confirm"
                type="password"
                placeholder="Re-enter password"
                value={pwConfirm}
                onChange={(e) => setPwConfirm(e.target.value)}
                autoComplete="new-password"
              />
              {pwMismatch && <p className="text-xs text-rose-600 dark:text-rose-400">Passwords do not match.</p>}
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => { setPwTarget(null); setPwValue(""); setPwConfirm(""); }}>
              Cancel
            </Button>
            <Button
              variant="outline"
              disabled={!pwTarget || sendPasswordReset.isPending}
              onClick={() => { if (pwTarget) sendPasswordReset.mutate({ memberId: pwTarget.memberId }); }}
            >
              {sendPasswordReset.isPending ? "Sending…" : "Send reset link"}
            </Button>
            <Button
              disabled={!pwValue || !pwConfirm || pwMismatch || pwTooShort || setMemberPassword.isPending}
              onClick={() => {
                if (!pwTarget || !pwValue || pwMismatch || pwTooShort) return;
                setMemberPassword.mutate({ memberId: pwTarget.memberId, password: pwValue });
              }}
            >
              <KeyRound className="size-4" />
              {setMemberPassword.isPending ? "Saving…" : "Set password"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Deactivate dialog */}
      <Dialog open={!!deactivateTarget} onOpenChange={(v) => !v && setDeactivateTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Deactivate {deactivateTarget?.name ?? deactivateTarget?.email}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 text-sm">
            {/* The list comes from @shared/ownedWork, the same array the
                reassignment iterates — a promise the code cannot quietly stop
                keeping. */}
            <p className="text-muted-foreground">
              Their {ownedWorkNounPhrase()} must be reassigned to another active member before deactivation.
            </p>
            <div className="space-y-1">
              <Label>Reassign owned work to</Label>
              <select aria-label="Reassign owned work to"
                className="w-full border rounded-md px-2 py-1.5 bg-background"
                value={reassignTo ?? ""}
                onChange={(e) => setReassignTo(e.target.value ? Number(e.target.value) : null)}
              >
                <option value="">— select member —</option>
                {activeOthers.map((m: any) => (
                  <option key={m.userId} value={m.userId}>
                    {m.name ?? m.email} · {m.role}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDeactivateTarget(null)}>
              Cancel
            </Button>
            <Button
              disabled={!reassignTo || deactivate.isPending}
              className="text-rose-700 dark:text-rose-400"
              onClick={() => {
                if (!deactivateTarget || !reassignTo) return;
                deactivate.mutate({ memberId: deactivateTarget.memberId, reassignToUserId: reassignTo });
              }}
            >
              <Mail className="size-4" /> Deactivate & reassign
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete (hard) Dialog — permanent, "as if never invited" */}
      <Dialog open={!!deleteTarget} onOpenChange={(v) => { if (!v) { setDeleteTarget(null); setDeleteReassignTo(null); } }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete {deleteTarget?.name ?? deleteTarget?.email}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 text-sm">
            <div className="rounded-md border border-rose-500/30 bg-rose-500/10 p-3 text-rose-700 dark:text-rose-300">
              <p className="font-medium">This permanently removes them — as if they were never invited.</p>
              <p className="text-xs mt-1">
                {(deleteTarget && ["pending", "expired"].includes(inviteStateOf(deleteTarget)))
                  ? "The invitation is deleted, with the placeholder account behind it if they have never used Velocity. A future invite to this email starts completely fresh."
                  : "Their account is removed from this workspace and the user record is deleted if they belong to no other workspace. This cannot be undone — use Deactivate instead if you might restore them."}
              </p>
            </div>
            <div className="space-y-1">
              <Label>Reassign owned work to <span className="text-muted-foreground font-normal">(required if they own any {ownedWorkNounPhrase()})</span></Label>
              <select aria-label="Reassign owned work to"
                className="w-full border rounded-md px-2 py-1.5 bg-background"
                value={deleteReassignTo ?? ""}
                onChange={(e) => setDeleteReassignTo(e.target.value ? Number(e.target.value) : null)}
              >
                <option value="">— none / not needed —</option>
                {(data ?? [])
                  .filter((m: any) => !m.deactivatedAt && m.userId !== deleteTarget?.userId)
                  .map((m: any) => (
                    <option key={m.userId} value={m.userId}>
                      {m.name ?? m.email} · {m.role}
                    </option>
                  ))}
              </select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => { setDeleteTarget(null); setDeleteReassignTo(null); }}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={del.isPending}
              onClick={() => {
                if (!deleteTarget) return;
                del.mutate({ memberId: deleteTarget.memberId, reassignToUserId: deleteReassignTo ?? undefined });
              }}
            >
              <Trash2 className="size-4" /> {del.isPending ? "Deleting…" : "Delete permanently"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Bulk Deactivate Dialog */}
      <Dialog open={bulkDeactivateOpen} onOpenChange={(v) => { if (!v) { setBulkDeactivateOpen(false); setBulkReassignTo(null); } }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Bulk deactivate {selected.size} member(s)</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <p className="text-sm text-muted-foreground">
              All owned {ownedWorkNounPhrase()} will be reassigned to the selected member.
              Members who are already deactivated, yourself, or peers above your rank will be skipped.
            </p>
            <div>
              <label className="text-sm font-medium">Reassign work to</label>
              <select aria-label="Reassign work to"
                className="mt-1 w-full border rounded-md px-2 py-1.5 text-sm bg-background"
                value={bulkReassignTo ?? ""}
                onChange={(e) => setBulkReassignTo(Number(e.target.value) || null)}
              >
                <option value="">Select member…</option>
                {allActiveOthers
                  .filter((m: any) => !selected.has(m.memberId))
                  .map((m: any) => (
                    <option key={m.userId} value={m.userId}>{m.name ?? m.email} ({m.role})</option>
                  ))}
              </select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => { setBulkDeactivateOpen(false); setBulkReassignTo(null); }}>Cancel</Button>
            <Button
              variant="destructive"
              disabled={!bulkReassignTo || bulkDeactivate.isPending}
              onClick={() => {
                if (!bulkReassignTo) return;
                bulkDeactivate.mutate({ memberIds: Array.from(selected), reassignToUserId: bulkReassignTo });
              }}
            >
              {bulkDeactivate.isPending ? "Deactivating…" : `Deactivate ${selected.size} member(s)`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Shell>
  );
}
