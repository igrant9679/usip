import { Button } from "@/components/ui/button";
import { accentText } from "@/lib/accentFill";
import { usePageTitle } from "@/lib/usePageTitle";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/_core/hooks/useAuth";
import { askBeforeSigningOut } from "@/lib/leaveGuard";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { WorkspaceSwitchList } from "@/components/usip/WorkspaceSwitchList";
import { PendingInvitations, usePendingInvitations } from "@/components/usip/PendingInvitations";
import { trpc } from "@/lib/trpc";
import { cn } from "@/lib/utils";
import { HelpHover } from "@/components/usip/HelpTip";
import { navHelpFor } from "@/lib/helpText";
import { PRIMARY_TOOLS, TOOLS, type ToolGroup } from "@/lib/toolRegistry";
import { CommandPalette, openCommandPalette } from "@/components/usip/CommandPalette";
import { LayoutGrid } from "lucide-react";
import {
  Activity,
  Bell,
  Building2,
  CalendarClock,
  Check,
  ChevronDown,
  ChevronsUpDown,
  ClipboardCheck,
  ClipboardList,
  Database,
  FileText,
  Heart,
  Inbox,
  KanbanSquare,
  LayoutDashboard,
  LayoutTemplate,
  ListChecks,
  LogOut,
  Mic2,
  Network,
  Package,
  PieChart,
  Search,
  Settings,
  Share2,
  Sparkles,
  Target,
  Users,
  Menu,
  Workflow,
  X,
  Zap,
  Upload,
  BarChart3,
  Filter,
  AlertTriangle,
  Ban,
  Mail,
  MailOpen,
  CalendarDays,
  Plug,
  MessageSquare,
  Bot,
  Radar,
  HelpCircle,
  GitFork,
  ScrollText,
  Home,
  Send,
  DollarSign,
  Wrench,
  ArrowRightCircle,
  ChevronRight,
  ChevronsLeft,
  MoreHorizontal,
  Phone,
  Globe,
  ShieldCheck,
  Plus,
  Loader2,
} from "lucide-react";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ElsieButton, adoptServerElsiePref } from "@/components/usip/Elsie";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { toast } from "sonner";
import { ReactNode, useEffect, useLayoutEffect, useState, useRef, createContext, useContext } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { rememberPage } from "@/lib/lastPage";
import { PageTransition } from "@/components/PageTransition";
import ErrorBoundary from "@/components/ErrorBoundary";
import { HelpDrawer } from "@/components/usip/HelpDrawer";
import { AssistantDrawer } from "@/components/usip/AssistantDrawer";
import { ElsieAssistButton, ElsieAssistPane } from "@/components/usip/ElsieAssistPane";
import { CommunicationsHeaderButton } from "@/components/usip/CommunicationsSwitch";
import { OutsideHoursHeaderButton } from "@/components/usip/OutsideHours";
import { assistantStore } from "@/lib/assistantStore";
import { useTheme, PALETTES } from "@/contexts/ThemeContext";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Moon, Sun, Check as CheckIcon, Palette } from "lucide-react";
import { isAdminRole } from "@shared/roleRank";
import { allowanceNewWorkspaceLine } from "@shared/prospectAllowance";
import { tuckedAway } from "@/lib/setupState";
import { EmailVerificationBanner } from "@/components/usip/EmailVerificationBanner";
import { ReadOnlyBanner } from "@/components/usip/ReadOnlyBanner";
import { WhatsNewBanner } from "@/components/usip/WhatsNew";
import { PageTitleRow } from "@/components/usip/PageTitleRow";
import { ProductSwitch } from "@/components/usip/ProductSwitch";
// ── Accent colour context ────────────────────────────────────────────────────
const AccentContext = createContext<string | null>(null);

/**
 * True when a page is rendered inside the Settings hub (audit 2026-10-20, U9;
 * batch CONB, 2026-11-08): Team, Audit log, Custom fields and Notifications
 * are settings, so the hub shows them in its own content panel. The hub is the
 * frame there, so Shell renders only the page, without a second sidebar and
 * top bar. Everywhere else it is false and nothing changes.
 */
export const ShellEmbedContext = createContext(false);
/**
 * True when the page around this one names the browser tab (2026-12-07): a
 * module hub (Lists, Inbound, Analytics, Meetings) and Data tools' LinkedIn
 * import tab. The embedded page's Shell then sets no title. Without it the
 * page that loaded last won, so Data tools' tab read "LinkedIn enrichment",
 * and leaving a tab put the default title back. The Settings hub does not
 * set it: it has no Shell, so its sections name the tab.
 */
export const ShellTitleOwnedContext = createContext(false);
/**
 * The page accent. Defaults to the active section's colour (published by
 * Shell's provider) — but when the user picks a non-default colour theme, the
 * palette swatch wins. The override lives HERE (not on the provider) because
 * several pages call this hook in the component that RENDERS <Shell>, i.e.
 * above the provider, where they'd otherwise only ever see the context default.
 */
const BRAND_BLUE = { c: "#1D4ED8", d: "#93C5FD" };
export function useAccentColor() {
  const { palette, theme } = useTheme();
  // Above the provider there is no section to ask: brand blue, in the theme's
  // own version. It was the light one in both, so figures, tabs and step
  // numbers on fifteen pages were dark blue on a dark card (2027-01-01).
  const sectionAccent = useContext(AccentContext) ?? BRAND_BLUE[theme === "dark" ? "d" : "c"];
  const p = PALETTES.find((x) => x.id === palette);
  // Dark mode takes the palette's dark swatch, so accent text and fills keep
  // their contrast on a dark card (dark-mode pass, 2026-12-08).
  const swatch = p ? (theme === "dark" ? p.darkSwatch : p.swatch) : undefined;
  return palette !== "teal" && swatch ? swatch : sectionAccent;
}

// Entry kinds that can appear in a NavGroup's `items` array:
//   - default link (no `kind` field): renders as a clickable nav row
//   - subhead: small uppercase label inside the group (e.g. Acquire's
//     "Prospect and enrich" / "Tools" sub-headers)
//   - miniPipeline: compact horizontal pipeline at the TOP of a group
//     (Acquire) — letter-pill per stage, clickable, active-highlighting
type NavLinkItem = { href: string; label: string; icon: any };
type NavSubhead = { kind: "subhead"; label: string; color?: string; darkColor?: string };
type NavMiniPipeline = {
  kind: "miniPipeline";
  // `short` is kept for backwards compatibility but no longer rendered;
  // `icon` (a lucide component) is what shows in the chip now so the
  // pipeline reads at narrow widths instead of P→L→C→A→π noise.
  stages: { href: string; label: string; short: string; icon?: any }[];
};
type NavItem = NavLinkItem | NavSubhead | NavMiniPipeline;
type NavGroup = { label: string; items: NavItem[]; color: string; darkColor: string; activeColor: string; activeBg: string; darkActiveBg: string };

// Legacy nav (pre-redesign). Retained ONLY because LEGACY_COLOR_BY_HREF derives
// per-route accent colours from it (legacy routes stay reachable via deep
// links). The live sidebar is built from TOP_LINKS / SECTIONS / BOTTOM_LINKS.
const _LEGACY_NAV: NavGroup[] = [
  {
    label: "Overview",
    color: "#1D4ED8",
    darkColor: "#93C5FD",
    activeColor: "#1D4ED8",
    activeBg: "rgba(29,78,216,0.10)",
    darkActiveBg: "rgba(147,197,253,0.12)",
    items: [
      { href: "/", label: "Dashboard", icon: LayoutDashboard },
      { href: "/v2/inbox", label: "Inbox", icon: Inbox },
      { href: "/calendar", label: "My Calendar", icon: CalendarDays },
    ],
  },
  {
    label: "Revenue Engine",
    color: "#059669",
    darkColor: "#6EE7B7",
    activeColor: "#059669",
    activeBg: "rgba(5,150,105,0.10)",
    darkActiveBg: "rgba(110,231,183,0.12)",
    // Trimmed 4 → 1. ARE sub-pages (/are/icp, /are/campaigns, /are/settings)
    // are tabs of the same product — discovery links added in the ARE Hub
    // page header so they remain reachable without sidebar clutter.
    items: [
      { href: "/are", label: "Revenue Engine", icon: Bot },
    ],
  },
  {
    label: "Acquire",
    color: "#B45309",
    darkColor: "#FCD34D",
    activeColor: "#B45309",
    activeBg: "rgba(180,83,9,0.10)",
    darkActiveBg: "rgba(252,211,77,0.12)",
    // Mini horizontal pipeline at the top reads as the "story" of this
    // section at a glance. Below it, the same stages plus support tools
    // are listed vertically under "Prospect and enrich" / "Tools" sub-headers.
    items: [
      {
        // The funnel the rep actually travels: Prospect → Lead → Opportunity
        // (Pipeline) → Customer (Closed Won). Contacts & Accounts are records
        // created along the way (see the "Records" sub-head), not stages.
        kind: "miniPipeline",
        stages: [
          { href: "/v2/people", label: "Prospects", short: "P", icon: Radar },
          { href: "/leads", label: "Leads", short: "L", icon: Target },
          { href: "/pipeline", label: "Pipeline", short: "Π", icon: KanbanSquare },
          { href: "/customers", label: "Customers", short: "★", icon: Heart },
        ],
      },
      { kind: "subhead", label: "Prospect and enrich", color: "#0891B2", darkColor: "#22D3EE" },
      // The "Prospects" item here was the People item under Records with a
      // different name over the same prospects.list rows; retired with the
      // /prospects list (phase 5 item 2, 2026-10-27). The funnel stage above
      // keeps the Prospect name — it is a stage, not a second page.
      { href: "/leads", label: "Leads", icon: Target },
      { href: "/pipeline", label: "Pipeline", icon: KanbanSquare },
      // "Records" are People and Companies — the two sitewide sources of truth
      // (owner, 2026-08-17). The old Contacts list is retired; /contacts now
      // redirects into People.
      { kind: "subhead", label: "Records", color: "#DB2777", darkColor: "#F472B6" },
      { href: "/v2/people", label: "People", icon: Users },
      { href: "/v2/companies", label: "Companies", icon: Building2 },
      { kind: "subhead", label: "Tools", color: "#EA580C", darkColor: "#FB923C" },
      // Import Contacts folded into Data Enrichment's tabs (owner ask
      // 2026-08-21) and Find Prospects into People → Net new (layout step 2);
      // /import and /find-prospects redirect with their query params intact,
      // and the tool registry still lists both by name.
      { href: "/data-health", label: "Data Health", icon: BarChart3 },
      // Moved from Operate — Lead Routing manages how new leads are
      // assigned to reps, which is conceptually a funnel-stage tool.
      { href: "/lead-routing", label: "Lead Routing", icon: Sparkles },
      { href: "/pipeline-alerts", label: "Pipeline Alerts", icon: AlertTriangle },
    ],
  },
  {
    label: "Engage",
    color: "#7C3AED",
    darkColor: "#C4B5FD",
    activeColor: "#7C3AED",
    activeBg: "rgba(124,58,237,0.10)",
    darkActiveBg: "rgba(196,181,253,0.12)",
    // Trimmed 16 → 8. Round 3 removed /research-pipeline (now opens
    // from /ai-pipeline) and renamed "AI Draft Queue" → "AI Pipeline"
    // since the two stages are now under one entry. Other removals:
    //   - /sender-pools         → opens from /sending-accounts
    //   - /snippets             → opens from /email-builder
    //   - /segment-rules        → opens from /segments
    //   - /email-drafts         → opens from /v2/sequences + /v2/inbox
    //   - /email-analytics      → the Email section of Analytics → Overview
    // (/sequences itself is retired into /v2/sequences, U14 2026-11-07.)
    //   - /connected-accounts   → opens from /sending-accounts
    //   - /email-suppressions   → opens from /sending-accounts
    items: [
      { href: "/segments", label: "Segments", icon: Filter },
      { href: "/sending-accounts", label: "Sending Accounts", icon: Mail },
      { href: "/email-builder", label: "Email Builder", icon: LayoutTemplate },
      { href: "/ai-pipeline", label: "AI Pipeline", icon: Sparkles },
      { href: "/social", label: "Social", icon: Share2 },
    ],
  },
  {
    // Closed Won lands here: the won account becomes a Customer, then CS
    // retains it (renewals, QBRs). Closes the funnel that starts at Acquire.
    label: "Customers",
    color: "#DC2626",
    darkColor: "#FCA5A5",
    activeColor: "#DC2626",
    activeBg: "rgba(220,38,38,0.10)",
    darkActiveBg: "rgba(252,165,165,0.12)",
    items: [
      { href: "/customers", label: "Customers", icon: Heart },
      { href: "/renewals", label: "Renewals", icon: CalendarClock },
      { href: "/qbrs", label: "QBRs", icon: ClipboardCheck },
    ],
  },
  {
    label: "Operate",
    color: "#0F766E",
    darkColor: "#5EEAD4",
    activeColor: "#0F766E",
    activeBg: "rgba(15,118,110,0.10)",
    darkActiveBg: "rgba(94,234,212,0.12)",
    // Trimmed 10 → 6. Removed:
    //   - /lead-routing  → moved to Acquire → Tools
    //   - /quota         → opens from /dashboards
    //   - /quotes        → opens from /proposals (similar customer-facing doc)
    //   - /territories   → opens from /lead-routing (routing config lives there)
    items: [
      { href: "/v2/tasks", label: "Tasks", icon: ListChecks },
      { href: "/mindmaps", label: "Mindmaps", icon: GitFork },
      { href: "/workflows", label: "Workflows", icon: Workflow },
      { href: "/dashboards", label: "Dashboards", icon: PieChart },
      { href: "/products", label: "Products", icon: Package },
      { href: "/proposals", label: "Proposals", icon: ClipboardList },
    ],
  },
  {
    label: "Admin",
    color: "#475569",
    darkColor: "#CBD5E1",
    activeColor: "#475569",
    activeBg: "rgba(71,85,105,0.10)",
    darkActiveBg: "rgba(203,213,225,0.12)",
    // Trimmed 10 → 5. Removed (links added on adjacent pages):
    //   - social accounts   → Settings › Social accounts (from /sending-accounts)
    //   - /tour-builder     → opens from /settings (super-admin tool)
    //   - /audit            → opens from /settings
    //   - /scim             → opens from /team (identity provisioning)
    //   - /prompt-templates → removed 2026-12-07; the address opens Brand voice
    items: [
      { href: "/team", label: "Team", icon: Users },
      { href: "/lead-scoring", label: "Lead Scoring", icon: Target },
      { href: "/custom-fields", label: "Custom Fields", icon: Database },
      { href: "/brand-voice", label: "Brand Voice", icon: Mic2 },
      { href: "/personas", label: "Personas", icon: Users },
      { href: "/settings", label: "Settings", icon: Settings },
    ],
  },
  // Removed Help group — now reached via the (?) button in the user
  // footer at the bottom of the sidebar. Saves an entire group header
  // for a one-item section.
];

// ── Redesigned sidebar model ─────────────────────────────────────────────────
// Light, sectioned rail. Top quick-links, collapsible sections, then a "More"
// section that preserves every pre-redesign page. New section items point at
// /v2/* placeholder pages we build out one at a time.
type NavLink = { href: string; label: string; icon: any; badge?: string; trailingChevron?: boolean; color?: string; darkColor?: string; adminOnly?: boolean };
type NavSection = { label: string; icon: any; items: NavLink[]; color: string; darkColor: string };

// Top quick-links: the three things opened every day (layout step 1,
// owner 2026-12-06). Dashboard is Home's Pipeline view (a click on Home),
// Elsie is the top-bar button on every page, and My Calendar shares a strip
// with Meetings, so none of the three needs a row of its own any more.
const TOP_LINKS: NavLink[] = [
  { href: "/v2/home", label: "Home", icon: Home, color: "#3B82F6", darkColor: "#93C5FD" },
  // One reply workspace (F25): Inbox and My Mailbox are its tabs now.
  { href: "/v2/inbox", label: "Inbox", icon: Inbox, color: "#1D4ED8", darkColor: "#93C5FD" },
  { href: "/v2/tasks", label: "Tasks", icon: ListChecks, color: "#0891B2", darkColor: "#22D3EE" },
];

// THE RAIL IS A BUDGET, NOT A CATALOG. It renders only the registry's
// `primary` tools (lib/toolRegistry — the ONE list of every destination).
// Everything else is one keystroke away in the Ctrl+K palette and one click
// away on All Tools (/v2/library); all three render from the same registry,
// so they can never disagree about what exists.
// Rail sections ARE THE STEPS OF THE WORK (owner, 2026-12-06, layout step 1):
// Find → Capture → Engage → Close → Automate and measure, named as verbs in
// the order the work happens. It replaces the sections named after products
// (2026-09-02), three of which held a single link. Settings and help are the
// rows under All tools, not a section.
const GROUP_META: { group: ToolGroup; label: string; icon: any; color: string; darkColor: string }[] = [
  { group: "Find", label: "Find", icon: Radar, color: "#EA580C", darkColor: "#FB923C" },
  { group: "Capture", label: "Capture", icon: Globe, color: "#DB2777", darkColor: "#F472B6" },
  { group: "Engage", label: "Engage", icon: Send, color: "#9333EA", darkColor: "#D8B4FE" },
  { group: "Close", label: "Close", icon: DollarSign, color: "#10B981", darkColor: "#34D399" },
  { group: "Automate and measure", label: "Automate and measure", icon: BarChart3, color: "#F59E0B", darkColor: "#FBBF24" },
];

/** Accent hues for tools whose group has no rail section (Library reach). */
const EXTRA_GROUP_COLORS: Partial<Record<ToolGroup, { c: string; d: string }>> = {
  "Daily": { c: "#3B82F6", d: "#93C5FD" },
  "Settings and help": { c: "#64748B", d: "#94A3B8" },
};

const SECTIONS: NavSection[] = GROUP_META.map((m) => ({
  label: m.label,
  icon: m.icon,
  color: m.color,
  darkColor: m.darkColor,
  items: PRIMARY_TOOLS.filter((t) => t.group === m.group && t.group !== "Daily").map((t) => ({
    href: t.href,
    label: t.label,
    icon: t.icon,
    adminOnly: t.adminOnly,
  })),
}));

const LIBRARY_LINK: NavLink = {
  href: "/v2/library",
  label: "All tools",
  icon: LayoutGrid,
  color: "#F43F5E",
  darkColor: "#FB7185",
};

// (The old "More" catch-all section is gone — every page either has one slot
// in a section above, moved to the Settings hub / Admin Settings panel, or is
// a superseded legacy page whose route still works via deep link.)

/**
 * The palette opens on Ctrl+K or Cmd+K (CommandPalette). The rail said "Ctrl K"
 * and the top bar "⌘K"; both now say the one this computer uses (G66).
 */
const PALETTE_SHORTCUT = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘K" : "Ctrl K";

// One Settings (layout step 1): the row opens the Settings hub for everyone.
// It was an "Admin Settings" menu of four shortcuts for admins and "Settings"
// for everyone else; the hub has every one of those sections and a search
// field. Deliverability suite left this list too: it is on the Sending
// accounts strip and on All Tools.
const BOTTOM_LINKS: NavLink[] = [
  { href: "/help", label: "Help Center", icon: HelpCircle, color: "#8B5CF6", darkColor: "#C4B5FD" },
  { href: "/v2/settings", label: "Settings", icon: Settings, color: "#64748B", darkColor: "#94A3B8" },
];

// ── Route → accent colour maps ───────────────────────────────────────────────
// Built once from the nav models so the page accent (PageHeader rule, StatCard,
// SubNav — all read AccentContext) tracks whichever section the route lives in.
// This is what spreads the per-section colour across the whole app, including
// the legacy pages reached via "More".
const SECTION_COLOR_BY_HREF: Record<string, { c: string; d: string }> = (() => {
  const m: Record<string, { c: string; d: string }> = {};
  for (const s of SECTIONS) for (const it of s.items) m[it.href] = { c: s.color, d: s.darkColor };
  for (const l of [...TOP_LINKS, ...BOTTOM_LINKS, LIBRARY_LINK]) if (l.color) m[l.href] = { c: l.color, d: l.darkColor ?? l.color };
  // Every registry tool keeps its group hue even when it has no rail slot —
  // demoted pages must not lose their section accent.
  for (const t of TOOLS) {
    if (m[t.href]) continue;
    const meta = GROUP_META.find((g) => g.group === t.group);
    const extra = EXTRA_GROUP_COLORS[t.group];
    if (meta) m[t.href] = { c: meta.color, d: meta.darkColor };
    else if (extra) m[t.href] = { c: extra.c, d: extra.d };
  }
  return m;
})();

const LEGACY_COLOR_BY_HREF: Record<string, { c: string; d: string }> = (() => {
  const m: Record<string, { c: string; d: string }> = {};
  for (const g of _LEGACY_NAV) {
    for (const it of g.items) {
      if ("href" in it) m[it.href] = { c: g.activeColor, d: g.darkColor };
      else if (it.kind === "miniPipeline") for (const st of it.stages) m[st.href] = { c: g.activeColor, d: g.darkColor };
    }
  }
  return m;
})();

/** Resolve the accent colour for a route by longest-prefix match against the
 *  section maps (v2 sections first, then legacy), falling back to brand blue. */
function resolveAccent(loc: string, isDark: boolean): string {
  const pick = (map: Record<string, { c: string; d: string }>) => {
    let best: { c: string; d: string } | null = null;
    let bestLen = -1;
    for (const href in map) {
      if ((loc === href || (href !== "/" && loc.startsWith(href + "/"))) && href.length > bestLen) {
        best = map[href];
        bestLen = href.length;
      }
    }
    return best;
  };
  const hit = pick(SECTION_COLOR_BY_HREF) ?? pick(LEGACY_COLOR_BY_HREF);
  if (hit) return isDark ? hit.d : hit.c;
  return isDark ? BRAND_BLUE.d : BRAND_BLUE.c;
}

export function Shell({ children, title, actions, byProduct }: {
  children: ReactNode; title?: string; actions?: ReactNode;
  /** The page shows one product's records at a time when asked: the top bar holds the switch. */
  byProduct?: boolean;
}) {
  const [location] = useLocation();
  const titleOwned = useContext(ShellTitleOwnedContext);
  usePageTitle(title, !titleOwned);
  const currentSearch = useSearch().replace(/^\?/, "");
  const embedded = useContext(ShellEmbedContext);
  // Elsie is told "the page the user came from" with each turn, query included
  // (the record's tab and the page's filters are in it).
  useEffect(() => { rememberPage(location, currentSearch); }, [location, currentSearch]);
  const { user, logout } = useAuth();
  const { workspaces, current, switchTo, isLoading } = useWorkspace();
  const [wsOpen, setWsOpen] = useState(false);
  // The switcher's search (U10); cleared each time it closes.
  const [wsQuery, setWsQuery] = useState("");
  const openSwitcher = (v: boolean) => { setWsOpen(v); if (!v) setWsQuery(""); };
  // Invitations waiting for this person (U10): a dot on the switcher, a list inside it.
  const pendingInvites = (usePendingInvitations().data ?? []).length;
  const [newWsOpen, setNewWsOpen] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  useEffect(() => {
    if (!mobileOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setMobileOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mobileOpen]);
  const [helpOpen, setHelpOpen] = useState(false);
  // Elsie from anywhere (owner ask 2026-09-08): Ctrl/Cmd+J toggles her
  // drawer on every page. Ctrl+K is the Library; J sits next to it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "j") {
        e.preventDefault();
        assistantStore.toggle();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const navRef = useRef<HTMLElement>(null);
  // Collapsible nav groups — persisted to localStorage so the choice survives
  // Shell's per-navigation remount (each page renders its own <Shell>).
  const NAV_COLLAPSED_KEY = "velocity_nav_collapsed";
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => {
    try {
      const raw = localStorage.getItem(NAV_COLLAPSED_KEY);
      if (raw) return new Set<string>(JSON.parse(raw));
    } catch { /* ignore */ }
    // Post-sale + admin-ish groups start collapsed to keep the rail short.
    return new Set<string>(["Customer success", "Saved records"]);
  });
  // "Not set up yet" (layout step 6): the rail rows whose page is not in use
  // wait in one group at the foot of the sections, closed until opened.
  const NAV_UNSET_OPEN_KEY = "velocity_nav_unset_open";
  const [unsetOpen, setUnsetOpen] = useState<boolean>(() => {
    try { return localStorage.getItem(NAV_UNSET_OPEN_KEY) === "1"; } catch { return false; }
  });
  const toggleUnset = () => setUnsetOpen((v) => {
    try { localStorage.setItem(NAV_UNSET_OPEN_KEY, v ? "0" : "1"); } catch { /* ignore */ }
    return !v;
  });
  const toggleGroup = (label: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(label)) next.delete(label); else next.add(label);
      try { localStorage.setItem(NAV_COLLAPSED_KEY, JSON.stringify([...next])); } catch { /* ignore */ }
      return next;
    });
  };
  // Preserve sidebar scroll position across route changes so clicking a nav
  // item deep in the list never causes the sidebar to jump back to the top.
  //
  // The previous in-memory useRef silently failed because every page
  // component renders its own <Shell>, which means Shell unmounts and
  // remounts on every navigation — the ref reinitialised to 0 each
  // time. Persisting to sessionStorage survives the remount; using
  // session (not local) storage so the position resets on tab close,
  // which is the expected behavior.
  const SIDEBAR_SCROLL_KEY = "velocity_sidebar_scrollTop";
  useLayoutEffect(() => {
    const el = navRef.current;
    if (!el) return;
    try {
      const saved = sessionStorage.getItem(SIDEBAR_SCROLL_KEY);
      if (saved) {
        const n = Number(saved);
        if (Number.isFinite(n)) el.scrollTop = n;
      }
    } catch {
      // sessionStorage can throw in strict privacy modes; safe to ignore.
    }
  }, []);
  const { data: unread } = trpc.notifications.unreadCount.useQuery(undefined, { enabled: !!current, refetchInterval: 30_000 });
  const { theme, toggleTheme, palette, setPalette } = useTheme();

  // Colour theme follows the ACCOUNT: adopt the server-stored palette once per
  // mount (server wins across devices; localStorage is the instant-boot cache).
  // The pickers write both localStorage (via setPalette) and the server.
  const appearanceQ = trpc.profile.getMyAppearance.useQuery(undefined, { staleTime: 60_000 });
  const adoptedServerPalette = useRef(false);
  useEffect(() => {
    if (adoptedServerPalette.current || !appearanceQ.data) return;
    adoptedServerPalette.current = true;
    const server = (appearanceQ.data.themePalette ?? "teal") as typeof palette;
    if (PALETTES.some((p) => p.id === server) && server !== palette) setPalette(server);
    // Elsie rides the same query — her on/off follows the account too, and
    // adopting it here costs no extra request.
    adoptServerElsiePref(appearanceQ.data.elsieEnabled !== false);
  }, [appearanceQ.data]); // eslint-disable-line react-hooks/exhaustive-deps

  // Per-workspace logo for the sidebar + switcher. The brand COLOUR is applied
  // app-wide by WorkspaceBrandingSync (mounted in AuthGate) — deliberately not
  // here, because the settings hub renders without Shell and would miss it.
  // Same query key, so react-query serves both from one fetch.
  const brandingQ = trpc.workspace.getBranding.useQuery(undefined, { enabled: !!current, staleTime: 60_000 });
  const workspaceLogo = brandingQ.data?.logoUrl ?? null;

  // What this workspace has in use (layout step 6, setup.status): Calls,
  // LinkedIn, Customers and Inbound leave their sections for "Not set up yet"
  // until they have something to show. Nothing moves until the answer loads.
  const setupQ = trpc.setup.status.useQuery(undefined, { enabled: !!current, staleTime: 60_000 });
  const tucked = tuckedAway(setupQ.data?.inUse);

  // "Set as home" is the person's now, read by the home page itself (U33,
  // hooks/useHomeView): the Home link opens whichever view they chose.
  const topLinks = TOP_LINKS;

  const isDark = theme === "dark";
  // Accent tracks the active section's colour and is published on AccentContext,
  // so PageHeader / StatCard / SubNav across the whole app pick up the hue of
  // whatever section the current route belongs to.
  const accentColor = resolveAccent(location, isDark);

  // ── Sidebar renderers (light, sectioned, colour-per-section rail) ───────
  const renderNavLink = (l: NavLink, opts?: { indented?: boolean; color?: string; darkColor?: string }) => {
    // A link to a view (/v2/home?view=pipeline) is active on that view only.
    const [hrefPath, hrefQuery] = l.href.split("?");
    const params = currentSearch.split("&");
    // A row for a page yields to a rail row for one of its tabs (no rail row
    // is a tab since layout step 2 folded Find prospects into People; the
    // rule stays for the next one).
    const tabRowActive = !hrefQuery && PRIMARY_TOOLS.some((t) => {
      const [p, q] = t.href.split("?");
      return p === l.href && !!q && location === p && params.includes(q);
    });
    const active = hrefQuery
      ? location === hrefPath && params.includes(hrefQuery)
      : !tabRowActive && (location === l.href || (l.href !== "/" && location.startsWith(l.href + "/")));
    const Icon = l.icon;
    // Colour precedence: explicit link colour → the page's legacy section hue
    // (this is what gives every "More" item its own functional-area colour)
    // → the enclosing section colour → the route accent.
    const legacy = LEGACY_COLOR_BY_HREF[l.href];
    const color =
      (isDark
        ? (l.darkColor ?? legacy?.d ?? opts?.darkColor)
        : (l.color ?? legacy?.c ?? opts?.color)) ?? accentColor;
    // Hover help for EVERY nav item, from one registry. This is the single
    // choke point through which every sidebar link renders, so orientation
    // copy is added in lib/helpText.ts and never here.
    const help = navHelpFor(l.href);
    return (
      <HelpHover key={`${l.href}-${l.label}`} body={help?.body} side="right">
      <Link
        href={l.href}
        className={cn(
          "flex items-center gap-2.5 rounded-md px-3 py-2 text-[13px] transition-colors",
          opts?.indented && "ml-3",
          active ? "font-semibold" : "text-muted-foreground hover:text-foreground hover:bg-muted",
        )}
        style={active ? {
          background: `linear-gradient(135deg, ${color}3d, ${color}1a)`,
          color,
          boxShadow: `0 2px 8px -2px ${color}80, inset 0 0 0 1px ${color}59`,
        } : undefined}
      >
        <Icon className="size-4 shrink-0" style={{ color, opacity: active ? 1 : 0.95 }} />
        <span className="flex-1 truncate">{l.label}</span>
        {l.badge && (
          <span className="text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300">
            {l.badge}
          </span>
        )}
        {l.trailingChevron && <ChevronRight className="size-4 shrink-0 opacity-60" />}
      </Link>
      </HelpHover>
    );
  };

  const visibleItems = (s: NavSection) => s.items.filter((it) => !it.adminOnly || isAdminRole(current?.role));
  const renderSection = (s: NavSection) => {
    const collapsed = collapsedGroups.has(s.label);
    const SIcon = s.icon;
    const color = isDark ? s.darkColor : s.color;
    const items = visibleItems(s).filter((it) => !tucked.has(it.href));
    // A section whose every row waits under "Not set up yet" is not drawn.
    if (items.length === 0) return null;
    return (
      <div key={s.label} className="pt-1">
        <button
          type="button"
          onClick={() => toggleGroup(s.label)}
          aria-expanded={!collapsed}
          className="w-full flex items-center gap-2.5 rounded-md px-3 py-2 text-[13px] font-semibold text-foreground hover:bg-muted transition-colors"
        >
          <SIcon className="size-4 shrink-0" style={{ color }} />
          <span className="flex-1 text-left truncate">{s.label}</span>
          <ChevronDown
            className={cn("size-4 shrink-0 transition-transform", collapsed && "-rotate-90")}
            style={{ color }}
          />
        </button>
        {!collapsed && (
          <div className="mt-0.5 ml-3 space-y-0.5 border-l-2 pl-1.5" style={{ borderColor: `${color}66` }}>
            {items.map((it) => renderNavLink(it, { color: s.color, darkColor: s.darkColor }))}
          </div>
        )}
      </div>
    );
  };

  // close dropdowns/drawers on route change
  useEffect(() => {
    setWsOpen(false);
    setMobileOpen(false);
    setHelpOpen(false);
  }, [location]);
  // Inside the Settings hub: the page alone (U9). After every hook, so the
  // hook order is the same either way.
  if (embedded) {
    return (
      <AccentContext.Provider value={accentColor}>
        <div className="flex-1 min-h-0 overflow-y-auto" data-embedded-in="settings">{children}</div>
      </AccentContext.Provider>
    );
  }
  return (
    <AccentContext.Provider value={accentColor}>
    <div className="h-full flex bg-background text-foreground">
      {/* ⌘K palette — mounted once per Shell, listens globally */}
      <CommandPalette isAdmin={isAdminRole(current?.role)} />
      {/* The enforce2fa gate is mounted in App.tsx's AuthGate, not here: the
          settings hub renders without Shell, so it sat outside the gate (G66). */}
      {/* The rail is always open from 1024 px (lg). Below that it is a drawer
          behind the menu button: from 768 to 1023 px it took 240 px of the
          screen while the pages laid themselves out for all of it, and text
          beside a button got 3 to 90 px (2026-12-31). */}
      {/* Drawer backdrop */}
      {mobileOpen && (
        <div
          className="fixed inset-0 bg-black/50 z-40 lg:hidden"
          onClick={() => setMobileOpen(false)}
          aria-hidden="true"
        />
      )}
      {/* Sidebar */}
      <aside data-tour-id="sidebar-nav" className={cn(
        "w-60 shrink-0 bg-background text-foreground flex flex-col border-r border-border",
        "fixed inset-y-0 left-0 z-50 transform transition-[transform,visibility] duration-200 lg:translate-x-0 lg:static lg:transform-none",
        // Invisible while closed: off the screen alone left every link in the Tab order.
        mobileOpen ? "translate-x-0" : "-translate-x-full invisible lg:visible",
      )}
        // Palette-aware rail wash — the chosen theme visibly re-hues the nav.
        style={{ backgroundImage: "linear-gradient(180deg, color-mix(in oklch, var(--primary) 9%, transparent), color-mix(in oklch, var(--primary) 3%, transparent) 40%, transparent 75%)" }}
      >
        {/* Logo header — custom workspace logo if set, else the Velocity bolt
            (which follows the selected colour theme). */}
        <div className="px-4 pt-4 pb-3 flex items-center gap-2.5">
          {workspaceLogo ? (
            <img
              src={workspaceLogo}
              alt={`${current?.name ?? "Workspace"} logo`}
              className="h-7 max-w-[150px] object-contain shrink-0"
              onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = "none"; }}
            />
          ) : (
            <>
              <svg className="size-7 shrink-0" style={{ color: "var(--primary)" }} viewBox="0 0 24 24" fill="currentColor"><path d="M13 2L4.09 12.97 12 12l-1 9 8.91-10.97L12 11l1-9z"/></svg>
              <span className="text-xl font-bold tracking-tight">Velocity</span>
            </>
          )}
          {/* Closes the phone drawer. Called "Collapse sidebar" and shown on a
              desktop too, where the rail is always open and it did nothing (G66). */}
          <button
            type="button"
            onClick={() => setMobileOpen(false)}
            className="ml-auto shrink-0 p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted lg:hidden"
            title="Close menu"
            aria-label="Close menu"
          >
            <ChevronsLeft className="size-4" />
          </button>
        </div>

        <nav
          ref={navRef}
          className="flex-1 overflow-y-auto px-2 py-2 space-y-0.5"
          onScroll={(e) => {
            try { sessionStorage.setItem(SIDEBAR_SCROLL_KEY, String((e.currentTarget as HTMLElement).scrollTop)); } catch {}
          }}
        >
          {/* Search — opens the ⌘K palette; every demoted page is reachable here */}
          <button
            type="button"
            onClick={openCommandPalette}
            className="w-full flex items-center gap-2.5 rounded-md px-3 py-2 text-[13px] text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
          >
            <Search className="size-4 shrink-0 opacity-95" />
            <span className="flex-1 truncate text-left">Search…</span>
            <kbd className="text-[10px] px-1.5 py-0.5 rounded border border-border bg-muted/60">{PALETTE_SHORTCUT}</kbd>
          </button>

          {/* Top quick-links */}
          {topLinks.map((l) => renderNavLink(l))}

          <div className="my-2 border-t border-border" />

          {/* Sectioned rail — the five modules, in the order the work happens */}
          {SECTIONS.map((s) => renderSection(s))}

          {/* The rows not in use yet, each in its section's colour, in one
              closed group (layout step 6). It opens by itself on one of their pages. */}
          {(() => {
            const unset = SECTIONS.flatMap((s) => visibleItems(s).filter((it) => tucked.has(it.href)).map((it) => ({ it, s })));
            if (unset.length === 0) return null;
            const onUnsetPage = unset.some(({ it }) => location === it.href || location.startsWith(it.href + "/"));
            const open = unsetOpen || onUnsetPage;
            return (
              <div className="pt-1" data-nav-unset>
                <button
                  type="button"
                  onClick={toggleUnset}
                  aria-expanded={open}
                  className="w-full flex items-center gap-2.5 rounded-md px-3 py-2 text-[13px] text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                >
                  <Plus className="size-4 shrink-0 opacity-80" />
                  <span className="flex-1 text-left truncate">Not set up yet</span>
                  <span className="text-[11px] tabular-nums">{unset.length}</span>
                  <ChevronDown className={cn("size-4 shrink-0 transition-transform", !open && "-rotate-90")} />
                </button>
                {open && (
                  <div className="mt-0.5 ml-3 space-y-0.5 border-l-2 border-border pl-1.5">
                    {unset.map(({ it, s }) => renderNavLink(it, { color: s.color, darkColor: s.darkColor }))}
                  </div>
                )}
              </div>
            );
          })()}

          <div className="my-2 border-t border-border" />

          {/* Every page, grouped the same way, with its tabs listed on its card */}
          {renderNavLink(LIBRARY_LINK)}
        </nav>

        {/* Pinned bottom: Help Center and Settings, then the person's own menu */}
        <div className="border-t border-border px-2 py-2 space-y-0.5">
          {BOTTOM_LINKS.map((l) => renderNavLink(l))}
          <ProfileMenu name={user?.name ?? "Anonymous"} role={current?.role ?? ""} onSignOut={() => askBeforeSigningOut(() => void logout())} />
        </div>
      </aside>

      {/* Main column */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Topbar */}
        <header
          className="@container/bar relative h-14 border-b bg-card/60 backdrop-blur px-3 md:px-4 flex items-center gap-2 md:gap-3 sticky top-0 z-30"
        >
          {/* Palette-aware underline — instant feedback when switching themes */}
          <span
            aria-hidden
            className="absolute inset-x-0 bottom-0 h-0.5"
            style={{ background: "linear-gradient(90deg, var(--primary), color-mix(in oklch, var(--primary) 25%, transparent) 60%, transparent)" }}
          />
          {/* Opens the drawer */}
          <button
            data-tour-id="open-menu"
            className="lg:hidden p-2 rounded-md hover:bg-secondary"
            onClick={() => setMobileOpen((v) => !v)}
            aria-label={mobileOpen ? "Close menu" : "Open menu"}
          >
            {mobileOpen ? <X className="size-4" /> : <Menu className="size-4" />}
          </button>
          {/* Workspace switcher. A Popover (2026-10-06): the hand-rolled menu
              closed only on a route change, and switching workspace keeps the
              route, so it stayed open; it also ignored outside clicks and Esc. */}
          {/* It says where you are working, so from a tablet's width on it does not
              shrink at all: a fraction of a pixel less already cut "Demo" to
              "De…". The search box gives way first (its huge shrink), then the
              page's name (2026-12-31). */}
          <div className="relative min-w-0 max-w-[55vw] md:shrink-0 md:max-w-48 2xl:max-w-80" title={current?.name}>
            <Popover open={wsOpen} onOpenChange={openSwitcher}>
            <PopoverTrigger asChild>
            <button
              className="flex items-center gap-2 px-2.5 py-1.5 rounded-md hover:bg-secondary text-sm min-w-0 max-w-full"
              disabled={isLoading || !current}
            >
              {(current as { logoUrl?: string | null })?.logoUrl ? (
                <img src={(current as { logoUrl?: string | null }).logoUrl!} alt="" className="size-4 rounded-sm object-contain shrink-0" onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = "none"; }} />
              ) : (
                <Building2 className="size-4 text-muted-foreground shrink-0" />
              )}
              <span className="font-medium truncate">{current?.name ?? "Loading…"}</span>
              {pendingInvites > 0 && (
                <span className="shrink-0 rounded-full bg-primary px-1.5 text-[10px] font-semibold text-primary-foreground" aria-label={`${pendingInvites} invitation${pendingInvites === 1 ? "" : "s"} waiting`}>{pendingInvites}</span>
              )}
              <ChevronsUpDown className="size-3.5 text-muted-foreground shrink-0" />
            </button>
            </PopoverTrigger>
              <PopoverContent align="start" sideOffset={4} className="w-64 p-1 shadow-lg">
                {/* Invitations waiting for you, with Accept (U10). */}
                <PendingInvitations onAccepted={() => openSwitcher(false)} className="mb-1 border-b border-border pb-1" />
                {/* An archived workspace is badged, and only a super admin may
                    open it: everyone else is refused inside (audit 2026-10-20,
                    G36). A search box once the list is long (U10). Since layout
                    step 3 this is the app's only switcher, Settings included. */}
                <WorkspaceSwitchList
                  detailed
                  workspaces={workspaces}
                  currentId={current?.id}
                  query={wsQuery}
                  onQuery={setWsQuery}
                  onPick={(id) => { openSwitcher(false); if (current?.id !== id) switchTo(id); }}
                />
                {/* Creation is super_admin-only server-side; hiding it for
                    everyone else keeps the menu honest rather than offering a
                    button that always 403s. */}
                {current?.role === "super_admin" && (
                  <>
                    <div className="my-1 h-px bg-border" />
                    <button
                      onClick={() => { setWsOpen(false); setNewWsOpen(true); }}
                      className="w-full flex items-center gap-2 px-2 py-1.5 rounded-sm text-sm hover:bg-secondary"
                    >
                      <Plus className="size-3.5 text-muted-foreground" />
                      <span className="flex-1 text-left">New workspace</span>
                    </button>
                  </>
                )}
              </PopoverContent>
            </Popover>
            <NewWorkspaceDialog open={newWsOpen} onOpenChange={setNewWsOpen} onCreated={(id) => switchTo(id)} />
          </div>

          {title && <div className="hidden md:block text-sm text-muted-foreground truncate" title={title}>/ {title}</div>}
          {byProduct && <ProductSwitch />}
          <div className="flex-1" />

          {/* Elsie: one helper (2026-11-15). This button opens her drawer (also
              Ctrl+J); the sparkles button that used to open "AI Assistant"
              beside the theme toggle is gone, because it was the same thing. */}
          {/* One switch for email, LinkedIn and AI calls, on every page
              (2026-11-23). A quiet icon while they are on; a red pill that
              says Paused while they are not. */}
          <CommunicationsHeaderButton />
          {/* Only outside the send window, or while it is being passed over (2027-01-02). */}
          <OutsideHoursHeaderButton />
          <ElsieButton />
          {/* Her suggestions for this page, as a column beside it (2026-11-16). */}
          <ElsieAssistButton />

          {/* Opens the palette. It was a text box with no handler: typing in it
              did nothing at all (G66). */}
          <button
            type="button"
            onClick={openCommandPalette}
            className="hidden md:flex w-72 min-w-24 shrink-[1000000] items-center gap-2 px-2.5 py-1.5 rounded-md bg-secondary text-sm text-left text-muted-foreground hover:text-foreground"
          >
            <Search className="size-4" />
            <span className="min-w-0 flex-1 truncate">Search…</span>
            <kbd className="hidden shrink-0 whitespace-nowrap @4xl/bar:inline text-[10px] border px-1 rounded">{PALETTE_SHORTCUT}</kbd>
          </button>

          {actions}

          {/* Colour theme and dark mode are in the person's own menu at the
              foot of the sidebar (layout step 1), where Apollo keeps them. */}

          {/* Help Center — opens the contextual drawer (articles for this page,
              Ask AI, guided tours). Anchored in the topbar, NOT a floating FAB. */}
          <button
            type="button"
            data-tour-id="help-button"
            onClick={() => setHelpOpen(true)}
            className="p-2 rounded-md hover:bg-secondary text-muted-foreground hover:text-foreground transition-colors"
            title="Help Center"
            aria-label="Open Help Center"
          >
            <HelpCircle className="size-4" />
          </button>

          <Link href="/v2/inbox?tab=notifications" className="relative p-2 rounded-md hover:bg-secondary" title="Notifications" aria-label="Notifications">
            <Bell className="size-4" />
            {unread && unread > 0 ? (
              <span className="absolute top-1 right-1 size-2 rounded-full bg-primary" />
            ) : null}
          </Link>
        </header>
        {/* Nothing unless this account registered itself and has not confirmed its email (F1). */}
        <EmailVerificationBanner />
        {/* Nothing unless this workspace's membership has ended: read-only until which day. */}
        <ReadOnlyBanner />
        {/* What changed in Velocity since this person last looked (2026-12-09). */}
        <WhatsNewBanner />

        {helpOpen && <HelpDrawer onClose={() => setHelpOpen(false)} />}
        <AssistantDrawer />

        <main className="flex-1 overflow-auto bg-background">
          {/* A page's content that breaks shows its error here, inside the shell,
              so the sidebar and top bar stay usable; the route boundary in
              App.tsx sat above Shell, so any crash replaced the whole screen
              (G37). Leaving the page clears it. */}
          <ErrorBoundary resetKey={location} inline>
            <PageTransition>{children}</PageTransition>
          </ErrorBoundary>
        </main>
      </div>
      {/* Elsie Assist: a column beside the page on a wide screen, over its
          right edge on a narrow one. Renders nothing while closed. */}
      <ElsieAssistPane />
    </div>
    </AccentContext.Provider>
  );
}

/**
 * The person's own menu: the name row at the foot of the sidebar (layout step
 * 1). It holds what is about this person rather than the workspace — colour
 * theme, dark mode, their profile and notification settings, and Sign out —
 * which took two buttons in the top bar and a help icon beside the name.
 */
function ProfileMenu({ name, role, onSignOut }: { name: string; role: string; onSignOut: () => void }) {
  const { theme, toggleTheme, palette, setPalette } = useTheme();
  const [open, setOpen] = useState(false);
  const [, navigate] = useLocation();
  // Best-effort account sync: the swatch has already changed locally, so a
  // failed write costs this device's preference, not the interaction.
  const saveAppearance = trpc.profile.updateMyAppearance.useMutation({ meta: { silentError: true } });
  const pick = (id: typeof palette) => {
    setPalette(id);
    saveAppearance.mutate({ themePalette: id }); // best-effort account sync
  };
  const go = (href: string) => { setOpen(false); navigate(href); };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="w-full flex items-center gap-2 px-2 pt-2 mt-1 border-t border-border text-xs text-muted-foreground text-left rounded-md hover:bg-muted"
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label="Your menu: colour theme, dark mode, profile and sign out"
        >
          <span className="size-7 rounded-full bg-muted flex items-center justify-center text-foreground shrink-0">{name.slice(0, 1).toUpperCase()}</span>
          <span className="flex-1 min-w-0">
            <span className="block text-foreground truncate text-[13px]">{name}</span>
            <span className="block truncate">{role}</span>
          </span>
          <ChevronsUpDown className="size-3.5 shrink-0 opacity-60" />
        </button>
      </PopoverTrigger>
      <PopoverContent side="right" align="end" sideOffset={12} collisionPadding={12} className="w-60 p-1.5">
        <div className="text-[11px] uppercase tracking-wide text-muted-foreground px-2 pt-1 pb-1.5">Colour theme</div>
        <div className="grid grid-cols-1 gap-0.5">
          {PALETTES.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => pick(p.id)}
              className={cn(
                "flex items-center gap-2.5 rounded-md px-2 py-1.5 text-[13px] hover:bg-muted text-left",
                palette === p.id && "bg-muted",
              )}
            >
              <span className="size-4 rounded-full border shadow-sm shrink-0" style={{ backgroundColor: p.swatch }} />
              <span className="flex-1">{p.label}</span>
              {palette === p.id && <CheckIcon className="size-3.5 text-muted-foreground" />}
            </button>
          ))}
        </div>
        <div className="my-1.5 border-t border-border" />
        {toggleTheme && (
          <button type="button" onClick={toggleTheme}
            className="w-full flex items-center gap-2.5 rounded-md px-2 py-1.5 text-[13px] hover:bg-muted text-left">
            {theme === "dark" ? <Sun className="size-4 text-muted-foreground" /> : <Moon className="size-4 text-muted-foreground" />}
            <span className="flex-1">{theme === "dark" ? "Light mode" : "Dark mode"}</span>
          </button>
        )}
        <button type="button" onClick={() => go("/v2/settings/profile")}
          className="w-full flex items-center gap-2.5 rounded-md px-2 py-1.5 text-[13px] hover:bg-muted text-left">
          <Users className="size-4 text-muted-foreground" />
          <span className="flex-1">Your profile</span>
        </button>
        <button type="button" onClick={() => go("/notification-prefs")}
          className="w-full flex items-center gap-2.5 rounded-md px-2 py-1.5 text-[13px] hover:bg-muted text-left">
          <Bell className="size-4 text-muted-foreground" />
          <span className="flex-1">Notification preferences</span>
        </button>
        <div className="my-1.5 border-t border-border" />
        <button type="button" onClick={() => { setOpen(false); onSignOut(); }}
          className="w-full flex items-center gap-2.5 rounded-md px-2 py-1.5 text-[13px] hover:bg-muted text-left">
          <LogOut className="size-4 text-muted-foreground" />
          <span className="flex-1">Sign out</span>
        </button>
      </PopoverContent>
    </Popover>
  );
}

/**
 * The page header. Since 2026-12-08 every page draws the same one
 * (PageTitleRow): icon, title, a line on what the page is for, the actions on
 * the right, then tabs. Kept under this name for the pages that call it.
 */
export function PageHeader({ title, description, pageKey, icon, children, className, style, tabs }: { title: string; description?: string; pageKey?: string; icon?: ReactNode; children?: ReactNode; className?: string; style?: React.CSSProperties; tabs?: ReactNode }) {
  const accent = useAccentColor();
  return (
    <PageTitleRow title={title} description={description} pageKey={pageKey} icon={icon} accent={accent} tabs={tabs} className={className} style={style}>
      {children}
    </PageTitleRow>
  );
}

/**
 * The number card: one design in two sizes (owner, 2026-12-08). There were
 * at least five: this one with a monospace figure, Home's goal cards, the
 * funnel boxes, Pipeline's plain cards, Analytics' left-edge cards and the
 * Email cards with an icon box, each with its own padding, type and edge.
 *
 *   ┃ LABEL                       [icon]
 *   ┃ 1,234
 *   ┃ a line on what it counts
 *   ┃ (footer: a trend, a goal bar, a fix link)
 *
 * The edge, the wash and the figure take the page's accent, or `color` when
 * the number has a colour of its own (green for won, violet for AI). A tone
 * (success, warning, danger) tints the whole card instead. "sm" is for rows
 * of four or more and for strips; "md" is the default. The label and the
 * line truncate, with the full text on hover, unless `hintWrap` is set for
 * a line that has to be read whole. Below 640 px both wrap: a phone has no
 * hover, and three to a row left a label 78 px.
 */
export function StatCard({ label, value, hint, tone, color, icon: Icon, size = "md", hintWrap, footer, loading, className }: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  tone?: "default" | "success" | "warning" | "danger";
  /** The figure's own colour, in place of the page accent. */
  color?: string;
  icon?: React.ComponentType<{ className?: string; style?: React.CSSProperties }>;
  size?: "sm" | "md";
  hintWrap?: boolean;
  footer?: ReactNode;
  loading?: boolean;
  className?: string;
}) {
  const accent = useAccentColor();
  const c = color ?? accent;
  const tinted = !!tone && tone !== "default";
  const toneCls = tone === "success" ? "text-emerald-700 bg-emerald-50 border-emerald-200 dark:text-emerald-300 dark:bg-emerald-950/40 dark:border-emerald-900"
    : tone === "warning" ? "text-amber-800 bg-amber-50 border-amber-200 dark:text-amber-300 dark:bg-amber-950/40 dark:border-amber-900"
    : tone === "danger" ? "text-rose-800 bg-rose-50 border-rose-200 dark:text-rose-300 dark:bg-rose-950/40 dark:border-rose-900"
    : "";
  const titleStr = typeof value === "string" || typeof value === "number" ? String(value) : undefined;
  const hintStr = typeof hint === "string" ? hint : undefined;
  return (
    <div
      data-stat-card={size}
      className={cn("@container rounded-xl border bg-card min-w-0 overflow-hidden", size === "sm" ? "p-3" : "p-4", toneCls, className)}
      style={!tinted ? {
        borderLeftWidth: "3px",
        borderLeftStyle: "solid",
        borderLeftColor: c,
        backgroundImage: `linear-gradient(135deg, ${c}1f 0%, ${c}08 45%, transparent 75%)`,
        boxShadow: `0 4px 14px -8px ${c}55`,
      } : undefined}
    >
      <div className="flex items-start gap-2">
        <div className="flex-1 min-w-0 text-[11px] uppercase text-muted-foreground font-medium break-words hyphens-auto leading-tight sm:truncate sm:leading-normal sm:tracking-wider" title={label}>{label}</div>
        {Icon && (
          <span className="shrink-0 -mt-0.5 rounded-md p-1" style={!tinted ? { backgroundColor: `${c}1f`, color: c } : undefined}>
            <Icon className="size-3.5" />
          </span>
        )}
      </div>
      {loading ? (
        <div className={cn("mt-1 rounded bg-muted animate-pulse", size === "sm" ? "h-6 w-16" : "h-7 w-20")} aria-label="Loading" />
      ) : (
        <div
          className={cn("font-semibold tabular-nums tracking-tight mt-1 truncate", size === "sm" ? "text-xl" : "text-xl @[14rem]:text-2xl")}
          title={titleStr}
          style={!tinted ? { color: accentText(c) } : undefined}
        >
          {value}
        </div>
      )}
      {hint && (
        <div className={cn("text-[11px] text-muted-foreground mt-1", hintWrap ? "leading-snug" : "break-words leading-snug sm:truncate sm:leading-normal")} title={hintWrap ? undefined : hintStr}>{hint}</div>
      )}
      {footer && <div className="mt-2">{footer}</div>}
    </div>
  );
}

export function EmptyState({ icon: Icon = Sparkles, title, description, action }: { icon?: any; title: string; description?: string; action?: ReactNode }) {
  return (
    <div className="text-center py-16 px-4">
      <div className="mx-auto size-12 rounded-full bg-secondary flex items-center justify-center mb-3">
        <Icon className="size-5 text-muted-foreground" />
      </div>
      <h3 className="text-sm font-semibold">{title}</h3>
      {description && <p className="text-sm text-muted-foreground mt-1 max-w-sm mx-auto break-words">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

/**
 * An empty widget: a short note and ONE next step (owner, 2026-12-08). A
 * flat $0 chart, a donut with nothing in it or a "No data" line in a box
 * sized for a chart told nobody what to do, and kept the box tall. This is
 * small on purpose, so an empty widget takes little room; the step is a link
 * (`actionHref`) or a button (`onAction`).
 */
export function EmptyNote({ icon: Icon = Sparkles, title, description, actionLabel, actionHref, onAction, className }: {
  icon?: React.ComponentType<{ className?: string; style?: React.CSSProperties }>;
  title: string;
  description?: string;
  actionLabel?: string;
  actionHref?: string;
  onAction?: () => void;
  className?: string;
}) {
  const accent = useAccentColor();
  const step = actionLabel && (actionHref || onAction);
  const stepCls = "mt-2.5 inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium hover:bg-secondary transition-colors";
  return (
    <div data-empty-note className={cn("flex flex-col items-center text-center py-6 px-4", className)}>
      <span className="size-8 rounded-full flex items-center justify-center mb-2" style={{ backgroundColor: `${accent}1a`, color: accent }}>
        <Icon className="size-4" />
      </span>
      <p className="text-[13px] font-medium">{title}</p>
      {description && <p className="text-xs text-muted-foreground mt-0.5 max-w-xs">{description}</p>}
      {step && (actionHref
        ? <Link href={actionHref} className={stepCls} style={{ color: accentText(accent), borderColor: `${accent}55` }}>{actionLabel} →</Link>
        : <button type="button" onClick={onAction} className={stepCls} style={{ color: accentText(accent), borderColor: `${accent}55` }}>{actionLabel}</button>)}
    </div>
  );
}

/** Skeleton placeholder for a loading list/table — drop in where rows render
 *  so the layout appears instantly instead of a blank spinner. */
export function TableSkeleton({ rows = 6, className }: { rows?: number; className?: string }) {
  return (
    <div className={cn("p-3 space-y-2.5", className)} aria-busy="true" aria-live="polite">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="flex items-center gap-3">
          <Skeleton className="h-4 w-4 rounded" />
          <Skeleton className="h-4 flex-1" />
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-4 w-16" />
        </div>
      ))}
    </div>
  );
}

/** Error state for a failed query, distinct from "empty", with a Retry. */
/**
 * A load that failed — never shown as the empty state, which reads as "there
 * is nothing here" (audit 2026-10-20, X1.6). `what` names it ("routing
 * rules"); `compact` is the one-line form for a panel, or for a refresh that
 * failed while the data is still on screen. See QueryState.tsx.
 */
export function QueryError({ message, onRetry, what, compact }: { message?: string; onRetry?: () => void; what?: string; compact?: boolean }) {
  const title = `Couldn’t load ${what ?? "this"}`;
  const body = message?.trim() ? message.trim().slice(0, 300) : "Something went wrong fetching this data.";
  if (compact) {
    return (
      <div role="alert" className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm">
        <AlertTriangle className="size-4 text-destructive shrink-0 mt-0.5" aria-hidden="true" />
        <div className="flex-1 min-w-0">
          <span className="font-medium">{title}.</span> <span className="text-muted-foreground break-words">{body}</span>
        </div>
        {onRetry && <Button variant="outline" size="sm" className="h-7 shrink-0" onClick={onRetry}>Retry</Button>}
      </div>
    );
  }
  return (
    <div role="alert" className="text-center py-16 px-4">
      <div className="mx-auto size-12 rounded-full bg-destructive/10 flex items-center justify-center mb-3">
        <AlertTriangle className="size-5 text-destructive" aria-hidden="true" />
      </div>
      <h3 className="text-sm font-semibold">{title}</h3>
      <p className="text-sm text-muted-foreground mt-1 max-w-sm mx-auto break-words">{body}</p>
      {onRetry && <div className="mt-4"><Button variant="outline" size="sm" onClick={onRetry}>Retry</Button></div>}
    </div>
  );
}

/** One pill in the SubNav strip. Every pill is shaded with the current
 *  section accent — a subtle tint when inactive, a stronger fill + solid
 *  border + bold text when active — so the in-page nav reads as part of the
 *  section you're in while keeping a clear active/inactive hierarchy. Hover
 *  is tracked locally so the tint can deepen on the dynamic accent colour
 *  (which can't be expressed with a static Tailwind hover class). */
/** One pill of a strip; ModuleHub draws its tabs with it too (layout step 4). */
/**
 * One tab of a page's navigation row (owner, 2026-12-08: "make the inner
 * buttons wider and stand out so people know that they are part of the
 * navigation"). The tinted pills with a dot read as filter chips; a tab is a
 * full-size button now: 40px tall, 14px text, a border and a card face, and
 * the tab you are on filled in the palette colour. On a wide screen the tabs
 * share the row (up to 16rem each); on a phone the row scrolls sideways.
 * `accent` is kept for callers; the fill is the palette's primary so its
 * text colour is the one tuned for it, in light and dark.
 */
export const SUB_NAV_ROW = "relative flex items-center gap-2 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden";
export const SUB_NAV_TAB = "inline-flex shrink-0 items-center justify-center whitespace-nowrap h-10 px-5 min-w-[8.5rem] md:flex-1 md:max-w-[16rem] rounded-lg border text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
export function SubNavPill({ href, label, title, active }: { href: string; label: string; title?: string; active: boolean; accent?: string }) {
  return (
    <Link
      href={href}
      title={title}
      aria-current={active ? "page" : undefined}
      data-sub-nav-tab=""
      className={cn(
        SUB_NAV_TAB,
        active
          ? "bg-primary text-primary-foreground border-primary font-semibold shadow-sm"
          : "bg-card text-foreground/80 border-border font-medium shadow-xs hover:border-primary/50 hover:bg-primary/5 hover:text-foreground",
      )}
    >
      {label}
    </Link>
  );
}

/** A tab row that scrolls sideways on a phone opens with the current tab in view. */
export function useActiveTabInView<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    const row = ref.current;
    const tab = row?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!row || !tab || row.scrollWidth <= row.clientWidth) return;
    row.scrollLeft = Math.max(0, tab.offsetLeft - (row.clientWidth - tab.offsetWidth) / 2);
  });
  return ref;
}

/** Secondary navigation strip for related pages — replaces the cramped inline
 *  "Foo →" links that used to sit in the PageHeader action row. Highlights the
 *  active route. Render directly under <PageHeader>. */
export function SubNav({ items }: { items: Array<{ href: string; label: string; title?: string }> }) {
  const [loc] = useLocation();
  const accent = useAccentColor();
  // Inside the Settings hub its rail is the navigation (layout step 3): a
  // page's strip there would be a second list of the same sections.
  const embedded = useContext(ShellEmbedContext);
  const rowRef = useActiveTabInView<HTMLElement>();
  if (embedded) return null;
  return (
    <nav ref={rowRef} className={cn(SUB_NAV_ROW, "px-4 md:px-6 py-3.5 shrink-0")} aria-label="Section navigation">
      {items.map((it) => (
        <SubNavPill key={it.href} href={it.href} label={it.label} title={it.title} active={loc === it.href} accent={accent} />
      ))}
    </nav>
  );
}

/**
 * NewWorkspaceDialog — super_admin-only workspace creation.
 *
 * Lives in Shell because the switcher is the only place the concept appears;
 * there is no workspace-management page to hang it off, and inventing one for a
 * single button would be worse.
 *
 * Demo data is opt-IN. A client workspace pre-filled with invented accounts and
 * [Demo] campaigns is worse than an empty one — several engines read those rows
 * as real, and the enrichment sweeper has to filter them out by name.
 */
function NewWorkspaceDialog({
  open, onOpenChange, onCreated,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onCreated: (id: number) => void;
}) {
  const utils = trpc.useUtils();
  const [name, setName] = useState("");
  const [seedDemoData, setSeedDemoData] = useState(false);
  // What it gets from the plan (owner 2026-12-29: it shares this workspace's
  // amount). Not said to the platform owner, whose workspaces are unlimited.
  const { user } = useAuth();
  const allowance = trpc.spend.allowance.useQuery(undefined, { enabled: open && !!user && user.role !== "admin", staleTime: 30_000, retry: false });
  const shares = allowance.data?.plan ? allowanceNewWorkspaceLine(allowance.data) : null;

  const create = trpc.workspace.create.useMutation({
    onSuccess: async (r: any) => {
      // Refresh the switcher BEFORE switching, or the new id is not yet a
      // member row the context knows about and the switch is rejected.
      await utils.workspace.list.invalidate();
      toast.success(`Created "${r.name}"`);
      onOpenChange(false);
      setName("");
      setSeedDemoData(false);
      onCreated(r.id);
    },
    onError: (e: any) => toast.error(e?.message ?? "Could not create the workspace"),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* sm:max-w-* — a bare max-w-* loses to the component default. */}
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>New workspace</DialogTitle></DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label>Workspace name</Label>
            <Input aria-label="Workspace name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Acme Nonprofit"
              autoFocus
              onKeyDown={(e) => { if (e.key === "Enter" && name.trim().length >= 2) create.mutate({ name: name.trim(), seedDemoData }); }}
            />
            <p className="text-[11px] text-muted-foreground">
              You will be its super admin. Members, mailboxes, API keys and autopilot
              settings are all separate from this workspace.
            </p>
            {shares && <p className="text-[11px] text-muted-foreground" data-new-workspace-shares>{shares}</p>}
          </div>
          <div className="flex items-start justify-between gap-3">
            <div>
              <Label className="text-sm">Add sample data</Label>
              <p className="text-[11px] text-muted-foreground">
                Demo accounts, contacts and campaigns for exploring the product. Leave
                off for a real client workspace.
              </p>
            </div>
            <Switch aria-label="Seed demo data" checked={seedDemoData} onCheckedChange={setSeedDemoData} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            disabled={create.isPending || name.trim().length < 2}
            onClick={() => create.mutate({ name: name.trim(), seedDemoData })}
            className="gap-1.5"
          >
            {create.isPending ? <Loader2 className="size-3.5 animate-spin" /> : null} Create workspace
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
