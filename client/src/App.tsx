import { Toaster } from "@/components/ui/sonner";
import { UpdateBar } from "@/components/UpdateBar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useAuth } from "@/_core/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { FreshPerWorkspace, WorkspaceProvider } from "@/contexts/WorkspaceContext";
import { Reconnecting } from "@/components/usip/Reconnecting";
import { WorkspaceAccessGate } from "@/components/usip/WorkspaceAccessGate";
import NotFound from "@/pages/NotFound";
import { TourEngineProvider } from "@/components/usip/TourEngine";
import { ElsieController } from "@/components/usip/Elsie";
import { WriteEmailHost } from "@/components/usip/WriteEmail";
import { Loader2, Eye, EyeOff, LogIn } from "lucide-react";
import { Route, Router as Wouter, Switch, useLocation } from "wouter";
import { installLeaveGuard, useGuardedLocation } from "@/lib/leaveGuard";
import { Suspense, useEffect, useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import ErrorBoundary from "./components/ErrorBoundary";
import { ThemeProvider } from "./contexts/ThemeContext";
import { WorkspaceBrandingSync } from "@/components/usip/WorkspaceBrandingSync";
import { WorkspaceCurrencySync } from "@/components/usip/WorkspaceCurrencySync";
import { MfaRequiredGate } from "@/components/usip/MfaRequiredGate";
import { IpNotAllowedGate } from "@/components/usip/IpNotAllowedGate";
import { ConfirmProvider } from "@/components/usip/Common";
import { safeReturnPath } from "@shared/returnPath";
import { DEFAULT_MEMBERSHIP_SITE_URL } from "@shared/membership";
import { initialAuthMode, returnPathFor } from "@/lib/authRedirect";
import { usePageTitle } from "@/lib/usePageTitle";
import { lazyChunk } from "@/lib/lazyChunk";
import { SETTINGS_HOME, movedSettingsUrl } from "@/lib/settingsRoutes";
import { movedModuleUrl } from "@/lib/moduleRoutes";

/*
 * Every page is its own chunk, loaded when its route first renders (audit
 * 2026-10-20, Phase 4, X2.4). They were all imported up front, so the sign-in
 * page alone downloaded the whole app. See lib/lazyChunk.ts.
 */
const AccountRedirect = lazyChunk(() => import("@/pages/usip/AccountRedirect"));
const ContactRedirect = lazyChunk(() => import("@/pages/usip/ContactRedirect"));
const Customers = lazyChunk(() => import("@/pages/usip/Customers"));
// Retired (U33, 2026-11-08): the Pipeline view of Home now; kept so the redirect can be undone in one line; see @/lib/retiredRoutes.
const Dashboard = lazyChunk(() => import("@/pages/usip/Dashboard"));
// Retired (F25, 2026-11-07): kept so the redirect can be undone in one line; see @/lib/retiredRoutes.
const Inbox = lazyChunk(() => import("@/pages/usip/Inbox"));
// Retired (F25, 2026-11-07): kept so the redirect can be undone in one line; see @/lib/retiredRoutes.
const Mailbox = lazyChunk(() => import("@/pages/usip/Mailbox"));
// The one reply workspace (F25): the four pages above and below are its tabs.
const InboxWorkspace = lazyChunk(() => import("@/pages/usip/InboxWorkspace"));
const People = lazyChunk(() => import("@/pages/usip/People"));
const UnknownPage = lazyChunk(() => import("@/pages/usip/UnknownPage"));
const CompaniesHub = lazyChunk(() => import("@/pages/usip/CompaniesHub"));
const CompanyProfile = lazyChunk(() => import("@/pages/usip/CompanyProfile"));
const AIAssistant = lazyChunk(() => import("@/pages/usip/AIAssistant"));
const Calls = lazyChunk(() => import("@/pages/usip/Calls"));
const ListsHub = lazyChunk(() => import("@/pages/usip/ListsHub"));
const ListDetail = lazyChunk(() => import("@/pages/usip/ListDetail"));
const DataEnrichment = lazyChunk(() => import("@/pages/usip/DataEnrichment"));
const SequencesV2 = lazyChunk(() => import("@/pages/usip/SequencesV2"));
const SequenceEditor = lazyChunk(() => import("@/pages/usip/SequenceEditor"));
const Home = lazyChunk(() => import("@/pages/usip/Home"));
const Library = lazyChunk(() => import("@/pages/usip/Library"));
const ProspectDetail = lazyChunk(() => import("@/pages/usip/ProspectDetail"));
const LeadDetail = lazyChunk(() => import("@/pages/usip/LeadDetail"));
const OpportunityDetail = lazyChunk(() => import("@/pages/usip/OpportunityDetail"));
// Layout step 4: Analytics, Inbound and Meetings are pages with tabs.
const AnalyticsHub = lazyChunk(() => import("@/pages/usip/AnalyticsHub"));
const InboundHub = lazyChunk(() => import("@/pages/usip/InboundHub"));
const MeetingsHub = lazyChunk(() => import("@/pages/usip/MeetingsHub"));
const FindProspects = lazyChunk(() => import("@/pages/usip/FindProspects"));
const Pipeline = lazyChunk(() => import("@/pages/usip/Pipeline"));
const Products = lazyChunk(() => import("@/pages/usip/Products"));
const ProductDetail = lazyChunk(() => import("@/pages/usip/ProductDetail"));
// Kept, unrouted (audit F34): /quotes redirects to /proposals, where a quote
// is the proposal's pricing. Put its <Route> line back to undo the redirect.
const Quotes = lazyChunk(() => import("@/pages/usip/Quotes"));
const QBRs = lazyChunk(() => import("@/pages/usip/QBRs"));
const Renewals = lazyChunk(() => import("@/pages/usip/Renewals"));
// Retired (U14, 2026-11-07): kept so the redirect can be undone in one line; see @/lib/retiredRoutes.
const Sequences = lazyChunk(() => import("@/pages/usip/Sequences"));
const Settings = lazyChunk(() => import("@/pages/usip/Settings"));
const SettingsHub = lazyChunk(() => import("@/pages/usip/SettingsHub"));
const Social = lazyChunk(() => import("@/pages/usip/Social"));
// Retired (R72, X6.3, 2026-11-08): kept so the redirect can be undone in one line; see @/lib/retiredRoutes.
const Tasks = lazyChunk(() => import("@/pages/usip/Tasks"));
const TasksV2 = lazyChunk(() => import("@/pages/usip/TasksV2"));
// Retired (F25, 2026-11-07): kept so the redirect can be undone in one line; see @/lib/retiredRoutes.
const ConversationsV2 = lazyChunk(() => import("@/pages/usip/ConversationsV2"));
// Retired (U13, 2026-11-08): kept so the redirect can be undone in one line; see @/lib/retiredRoutes.
const DealsV2 = lazyChunk(() => import("@/pages/usip/DealsV2"));
const WorkflowsV2 = lazyChunk(() => import("@/pages/usip/WorkflowsV2"));
const EmailsV2 = lazyChunk(() => import("@/pages/usip/EmailsV2"));
const SavedRedirect = lazyChunk(() => import("@/pages/usip/SavedRedirect"));
const RetiredRedirect = lazyChunk(() => import("@/pages/usip/RetiredRedirect"));
const PublicForm = lazyChunk(() => import("@/pages/PublicForm"));
const BookingPage = lazyChunk(() => import("@/pages/BookingPage"));
const MeetingPickPage = lazyChunk(() => import("@/pages/MeetingPickPage"));
const BookingManagePage = lazyChunk(() => import("@/pages/BookingManagePage"));
const LandingPage = lazyChunk(() => import("@/pages/LandingPage"));
const ResetPassword = lazyChunk(() => import("@/pages/ResetPassword"));
const ConfirmEmail = lazyChunk(() => import("@/pages/ConfirmEmail"));
const VerifyEmail = lazyChunk(() => import("@/pages/VerifyEmail"));
const ChatPage = lazyChunk(() => import("@/pages/ChatPage"));
const Workflows = lazyChunk(() => import("@/pages/usip/Workflows"));
// Retired (U14, 2026-11-07): kept so the redirect can be undone in one line; see @/lib/retiredRoutes.
const SequenceCanvas = lazyChunk(() => import("@/pages/usip/SequenceCanvas"));
const ResearchPipeline = lazyChunk(() => import("@/pages/usip/ResearchPipeline"));
const EmailBuilder = lazyChunk(() => import("@/pages/usip/EmailBuilder"));
const Snippets = lazyChunk(() => import("@/pages/usip/Snippets"));
const Personas = lazyChunk(() => import("@/pages/usip/Personas"));
const ResearchHome = lazyChunk(() => import("@/pages/usip/research/ResearchHome"));
const ResearchMarket = lazyChunk(() => import("@/pages/usip/research/ResearchMarket"));
const ResearchSector = lazyChunk(() => import("@/pages/usip/research/ResearchSector"));
const ResearchRun = lazyChunk(() => import("@/pages/usip/research/ResearchRun"));
const ResearchReport = lazyChunk(() => import("@/pages/usip/research/ResearchReport"));
const ResearchSectorReport = lazyChunk(() => import("@/pages/usip/research/ResearchSectorReport"));
const ImportContacts = lazyChunk(() => import("@/pages/usip/ImportContacts"));
const DataHealth = lazyChunk(() => import("@/pages/usip/DataHealth"));
const Segments = lazyChunk(() => import("@/pages/usip/Segments"));
const PipelineAlerts = lazyChunk(() => import("@/pages/usip/PipelineAlerts"));
// Retired (F25, 2026-11-07): kept so the redirect can be undone in one line; see @/lib/retiredRoutes.
const UnifiedInbox = lazyChunk(() => import("@/pages/usip/UnifiedInbox"));
const InviteAccept = lazyChunk(() => import("@/pages/InviteAccept"));
const JoinViaLink = lazyChunk(() => import("@/pages/JoinViaLink"));
const Proposals = lazyChunk(() => import("@/pages/usip/Proposals"));
const ProposalDetail = lazyChunk(() => import("@/pages/usip/ProposalDetail"));
const ProposalLibrary = lazyChunk(() => import("@/pages/usip/ProposalLibrary"));
const ProposalPortal = lazyChunk(() => import("@/pages/ProposalPortal"));
const AgreementSign = lazyChunk(() => import("@/pages/AgreementSign"));
const OAuthAuthorize = lazyChunk(() => import("@/pages/OAuthAuthorize"));
const AREHub = lazyChunk(() => import("@/pages/usip/AREHub"));
const AREIcpAgent = lazyChunk(() => import("@/pages/usip/AREIcpAgent"));
const ARECampaigns = lazyChunk(() => import("@/pages/usip/ARECampaigns"));
const Playbooks = lazyChunk(() => import("@/pages/usip/Playbooks"));
const ARECampaignDetail = lazyChunk(() => import("@/pages/usip/ARECampaignDetail"));
const AREApprovals = lazyChunk(() => import("@/pages/usip/AREApprovals"));
const AgreementRedirect = lazyChunk(() => import("@/pages/usip/AgreementRedirect"));
const AREProspectRedirect = lazyChunk(() => import("@/pages/usip/AREProspectRedirect"));
const ARESettings = lazyChunk(() => import("@/pages/usip/ARESettings"));
const HelpCenter = lazyChunk(() => import("@/pages/usip/HelpCenter"));
const HelpArticle = lazyChunk(() => import("@/pages/usip/HelpArticle"));
const TourBuilder = lazyChunk(() => import("@/pages/usip/TourBuilder"));
const Mindmaps = lazyChunk(() => import("@/pages/usip/Mindmaps"));
const MindmapCanvas = lazyChunk(() => import("@/pages/usip/MindmapCanvas"));
// Only for a page's error state (G37): the Shell is in every page's chunk, not the entry.
const LazyShell = lazyChunk(() => import("@/components/usip/Shell").then((m) => ({ default: m.Shell })));

function Landing() {
  // Sanitised at the READ, not at the use: this value reaches
  // `window.location.href` below as the fallback when the server sends no
  // redirect, and `//evil.com` starts with "/". See @shared/returnPath.
  // A deep link opened signed-out shows this form AT that link, so with no
  // ?returnPath= the current page is where to go back to (G33).
  const returnPath = returnPathFor(window.location);

  const [mode, setMode] = useState<"signin" | "signup" | "forgot">(() => initialAuthMode(window.location.search));
  usePageTitle(mode === "signup" ? "Create account" : mode === "forgot" ? "Reset password" : "Sign in");
  /** Forgot-password confirmation. Deliberately shown for ANY address — see below. */
  const [resetSent, setResetSent] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // MFA step: revealed after the server accepts the password but requires the
  // authenticator code (mfaRequired in the 401). TOTP/authenticator app only —
  // there is deliberately no SMS/text option.
  const [mfaStep, setMfaStep] = useState(false);
  const [totpCode, setTotpCode] = useState("");
  // A one-time backup code in place of the authenticator code (G15).
  const [useBackup, setUseBackup] = useState(false);
  // Signing up happens on the membership website (meyousocial.com), as on
  // LevelUp and Producer Studio. "Create one" (the app's own sign-up) is
  // offered only while SELF_SERVE_SIGNUP opens it: GET /api/auth/options.
  const [signUp, setSignUp] = useState<{ appSignUp: "off" | "trial"; membershipUrl: string }>({ appSignUp: "off", membershipUrl: DEFAULT_MEMBERSHIP_SITE_URL });
  useEffect(() => {
    let alive = true;
    fetch("/api/auth/options", { headers: { Accept: "application/json" }, credentials: "include" })
      .then((r) => (r.ok ? r.json() : null))
      .then((o) => {
        if (!alive || !o) return;
        const url = typeof o.membershipUrl === "string" && /^https:\/\//i.test(o.membershipUrl) ? o.membershipUrl : DEFAULT_MEMBERSHIP_SITE_URL;
        setSignUp({ appSignUp: o.appSignUp === "trial" ? "trial" : "off", membershipUrl: url });
      })
      .catch(() => {});
    return () => { alive = false; };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    // ── Forgot password ────────────────────────────────────────────────────
    // The server answers `{ ok: true }` for every address, known or not, so
    // this confirmation must be shown unconditionally too. Rendering "no such
    // account" here would leak exactly what the login handler's constant-time
    // compare exists to hide.
    if (mode === "forgot") {
      if (!email.trim()) {
        setError("Please enter your email address.");
        return;
      }
      setLoading(true);
      try {
        await fetch("/api/auth/forgot-password", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ email: email.trim().toLowerCase() }),
          credentials: "include",
        });
        setResetSent(true);
      } catch {
        setError("Network error. Please check your connection and try again.");
      } finally {
        setLoading(false);
      }
      return;
    }

    if (!email.trim() || !password) {
      setError("Please enter your email and password.");
      return;
    }
    if (mode === "signup" && password.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }
    if (mode === "signin" && mfaStep && !totpCode.trim()) {
      setError(useBackup ? "Enter one of your backup codes." : "Enter the 6-digit code from your authenticator app.");
      return;
    }
    setLoading(true);
    try {
      const endpoint = mode === "signup" ? "/api/auth/register" : "/api/auth/password-login";
      const body: Record<string, string> = {
        email: email.trim().toLowerCase(),
        password,
        returnPath,
      };
      if (mode === "signup" && name.trim()) body.name = name.trim();
      if (mfaStep && totpCode.trim()) {
        if (useBackup) body.backupCode = totpCode.trim();
        else body.totpCode = totpCode.trim();
      }

      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(body),
        credentials: "include",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        // MFA-enabled account: the first mfaRequired 401 means the password was
        // accepted and the server now wants the authenticator code — reveal the
        // code field. A second mfaRequired means the code was wrong.
        if (data.mfaRequired) {
          if (!mfaStep) setMfaStep(true);
          else setError(data.error ?? "That authentication code didn't match — try again.");
          return;
        }
        setError(
          data.error ?? (mode === "signup" ? "Sign-up failed. Please try again." : "Login failed. Please try again."),
        );
        return;
      }
      // Signed in with a backup code: say how many are left before leaving,
      // so a person running low knows to make a new set (G15).
      if (typeof data.backupCodesLeft === "number") {
        window.alert(
          data.backupCodesLeft === 0
            ? "That was your last backup code. Make a new set in Settings → Profile → Security."
            : `Signed in with a backup code. You have ${data.backupCodesLeft} left; you can make a new set in Settings → Profile → Security.`,
        );
      }
      // The server already sanitises `redirect`; re-checked here because this
      // is the sink, and a sink that trusts its caller is one refactor from
      // trusting the query string again.
      window.location.href = safeReturnPath(data.redirect ?? returnPath);
    } catch {
      setError("Network error. Please check your connection and try again.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-[#0F1F1B] text-[#FAF8F2] px-6">
      <div className="w-full max-w-sm space-y-6">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <svg aria-hidden="true" className="size-6 text-[#60A5FA] shrink-0" viewBox="0 0 24 24" fill="currentColor"><path d="M13 2L4.09 12.97 12 12l-1 9 8.91-10.97L12 11l1-9z"/></svg>
            <h1 className="text-3xl font-bold tracking-tight text-white">Velocity</h1>
          </div>
          <p className="text-[#A5B4FC] text-sm tracking-wide">The Unified Revenue Intelligence Platform</p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {mode === "signup" && (
            <div className="space-y-2">
              <Label htmlFor="signup-name" className="text-white/80">Name</Label>
              <Input
                id="signup-name"
                type="text"
                placeholder="Your name"
                value={name}
                onChange={(e) => { setName(e.target.value); setError(null); }}
                autoComplete="name"
                className="bg-white/10 border-white/20 text-white placeholder:text-white/30 focus:border-primary"
                disabled={loading}
              />
            </div>
          )}
          <div className="space-y-2">
            <Label htmlFor="login-email" className="text-white/80">Email</Label>
            <Input
              id="login-email"
              type="email"
              placeholder="you@company.com"
              value={email}
              onChange={(e) => { setEmail(e.target.value); setError(null); }}
              autoComplete="email"
              className="bg-white/10 border-white/20 text-white placeholder:text-white/30 focus:border-primary"
              disabled={loading}
            />
          </div>
          {mode !== "forgot" && (
          <div className="space-y-2">
            <Label htmlFor="login-password" className="text-white/80">Password</Label>
            <div className="relative">
              <Input
                id="login-password"
                type={showPassword ? "text" : "password"}
                placeholder={mode === "signup" ? "At least 8 characters" : "Your password"}
                value={password}
                onChange={(e) => { setPassword(e.target.value); setError(null); }}
                autoComplete={mode === "signup" ? "new-password" : "current-password"}
                className="bg-white/10 border-white/20 text-white placeholder:text-white/30 focus:border-primary pr-10"
                disabled={loading}
              />
              <button aria-label={showPassword ? "Hide password" : "Show password"}
                type="button"
                className="absolute right-3 top-1/2 -translate-y-1/2 text-white/40 hover:text-white/70"
                onClick={() => setShowPassword((v) => !v)}
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
            {mode === "signin" && !mfaStep && (
              <div className="text-right">
                <button
                  type="button"
                  className="text-xs text-white/50 hover:text-primary hover:underline"
                  onClick={() => { setMode("forgot"); setError(null); setResetSent(false); setPassword(""); }}
                >
                  Forgot password?
                </button>
              </div>
            )}
          </div>
          )}
          {mode === "forgot" && !resetSent && (
            <p className="text-xs text-white/50">
              Enter your email and we'll send a link to choose a new password. The link works once and expires in an hour.
            </p>
          )}
          {mode === "forgot" && resetSent && (
            <p className="text-sm text-white/80 bg-primary/10 border border-primary/30 rounded-md px-3 py-2">
              If an account exists for <strong>{email.trim().toLowerCase()}</strong>, a reset link is on its way. Check your inbox and spam folder.
            </p>
          )}
          {mode === "signin" && mfaStep && (
            <div className="space-y-2">
              <Label htmlFor="login-totp" className="text-white/80">{useBackup ? "Backup code" : "Authentication code"}</Label>
              <Input
                id="login-totp"
                inputMode={useBackup ? "text" : "numeric"}
                autoComplete="one-time-code"
                placeholder={useBackup ? "xxxxx-xxxxx" : "6-digit code"}
                value={totpCode}
                onChange={(e) => { setTotpCode(useBackup ? e.target.value.replace(/[^A-Za-z0-9\s-]/g, "") : e.target.value.replace(/[^\d\s]/g, "")); setError(null); }}
                className="bg-white/10 border-white/20 text-white placeholder:text-white/30 focus:border-primary tracking-widest"
                disabled={loading}
                autoFocus
              />
              <p className="text-xs text-white/40">
                {useBackup
                  ? "Enter one of the backup codes you saved when you set up 2FA. Each one works once."
                  : "Open your authenticator app and enter the current code."}
              </p>
              <button
                type="button"
                className="text-xs text-white/50 hover:text-primary hover:underline"
                onClick={() => { setUseBackup((v) => !v); setTotpCode(""); setError(null); }}
              >
                {useBackup ? "Use my authenticator app instead" : "Lost your phone? Use a backup code"}
              </button>
            </div>
          )}
          {error && (
            <p className="text-sm text-red-400 bg-red-500/10 border border-red-500/20 rounded-md px-3 py-2">
              {error}
            </p>
          )}
          {!(mode === "forgot" && resetSent) && (
          <Button
            type="submit"
            className="w-full bg-primary hover:bg-primary/90 text-primary-foreground font-semibold"
            disabled={loading}
          >
            {loading ? (
              <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> {mode === "signup" ? "Creating account…" : mode === "forgot" ? "Sending…" : mfaStep ? "Verifying…" : "Signing in…"}</>
            ) : (
              <><LogIn className="mr-2 h-4 w-4" /> {mode === "signup" ? "Create account" : mode === "forgot" ? "Send reset link" : mfaStep ? "Verify code" : "Sign in"}</>
            )}
          </Button>
          )}
        </form>

        <p className="text-sm text-white/60 text-center">
          {mode === "forgot" ? (
            <>
              Remembered it?{" "}
              <button
                type="button"
                className="text-primary hover:underline font-medium"
                onClick={() => { setMode("signin"); setError(null); setResetSent(false); }}
              >
                Back to sign in
              </button>
            </>
          ) : mode === "signin" && signUp.appSignUp === "trial" ? (
            <>
              Don't have an account?{" "}
              <button
                type="button"
                className="text-primary hover:underline font-medium"
                onClick={() => { setMode("signup"); setError(null); setMfaStep(false); setTotpCode(""); setUseBackup(false); }}
              >
                Create one
              </button>
              <span className="block mt-2">
                Or{" "}
                <a href={signUp.membershipUrl} className="text-primary hover:underline font-medium" data-testid="join-meyousocial">
                  join through MeYouSocial
                </a>
              </span>
            </>
          ) : mode === "signin" ? (
            <>
              Don't have an account?{" "}
              <a href={signUp.membershipUrl} className="text-primary hover:underline font-medium" data-testid="join-meyousocial">
                Join through MeYouSocial
              </a>
            </>
          ) : (
            <>
              Already have an account?{" "}
              <button
                type="button"
                className="text-primary hover:underline font-medium"
                onClick={() => { setMode("signin"); setError(null); setMfaStep(false); setTotpCode(""); setUseBackup(false); }}
              >
                Sign in
              </button>
            </>
          )}
        </p>
      </div>
    </div>
  );
}

// InviteReturnRedirect is gone (audit G67, 2026-11-07): it read a
// sessionStorage key nothing wrote. InviteAccept carries its own return path
// through password-login.

/**
 * A settings page's old address (layout step 3): it renders inside the
 * Settings hub now, so the address goes to that section, keeping its query
 * and hash (an OAuth return carries its result there). The hub gates sign-in.
 */
function MovedToSettings({ from }: { from: string }) {
  const [, navigate] = useLocation();
  useEffect(() => {
    navigate(movedSettingsUrl(from, window.location.search, window.location.hash) ?? SETTINGS_HOME, { replace: true });
  }, [from, navigate]);
  return null;
}

/**
 * An old address of a page that is a tab now (layout step 4): Analytics,
 * Inbound or Meetings. Same contract as MovedToSettings: the query and the
 * hash come along, and the hub gates sign-in.
 */
function MovedToTab({ from }: { from: string }) {
  const [, navigate] = useLocation();
  useEffect(() => {
    navigate(movedModuleUrl(from, window.location.search, window.location.hash) ?? "/", { replace: true });
  }, [from, navigate]);
  return null;
}

/**
 * The LinkedIn import's old address (2026-12-07): it is a tab of Data tools
 * now. The batch on screen (?batch=) and anything else in the query come along.
 * The URL is built here, not with dataEnrichmentTabs' tabRedirectUrl: App
 * imports no page module up front (the slug is pinned against that helper).
 */
function LinkedInImportRedirect() {
  const [, navigate] = useLocation();
  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    sp.set("tab", "linkedin-import");
    navigate(`/v2/data-enrichment?${sp.toString()}`, { replace: true });
  }, [navigate]);
  return null;
}

function AuthGate({ children }: { children: React.ReactNode }) {
  const { user, loading, unreachable, refresh } = useAuth();
  // Before the sign-in form: no answer is not "signed out" (2026-12-27).
  if (unreachable) return <Reconnecting onRetry={() => void refresh()} />;
  if (loading) return <PageLoading />;
  if (!user) return <Landing />;
  // WorkspaceBrandingSync sits here, not in Shell — the settings hub renders
  // without Shell, so brand colours would otherwise never reach it. The access
  // gate too: someone with no workspace to work in gets a screen that says
  // why, on every page (audit 2026-10-20, G35). The enforce2fa gate lives here
  // so it covers every authed page; in Shell it missed the settings hub (G66).
  // The workspace currency (F29) sits here for the same reason.
  return <WorkspaceProvider><WorkspaceBrandingSync /><MfaRequiredGate /><IpNotAllowedGate /><WorkspaceCurrencySync><WorkspaceAccessGate><PageBoundary>{children}</PageBoundary></WorkspaceAccessGate></WorkspaceCurrencySync></WorkspaceProvider>;
}

/**
 * Each signed-in page's own boundary (final pass 2026-11-07, G37). Shell has
 * one around a page's content, but a page that throws in its own body never
 * reaches its Shell, so the route boundary above every Shell caught it and the
 * sidebar went too. This one sits inside the route, keyed by the path, and
 * shows the error inside a Shell, so navigation stays and leaving clears it.
 */
function PageBoundary({ children }: { children: React.ReactNode }) {
  const [path] = useLocation();
  return (
    <ErrorBoundary resetKey={path} inline wrap={(content) => <Suspense fallback={content}><LazyShell>{content}</LazyShell></Suspense>}>
      <FreshPerWorkspace>{children}</FreshPerWorkspace>
    </ErrorBoundary>
  );
}

/** An address with no page: inside the app for somebody signed in, on its own for a visitor. */
function UnknownAddress() {
  const { user, loading } = useAuth();
  if (loading) return <PageLoading />;
  return user ? <AuthGate><UnknownPage /></AuthGate> : <NotFound />;
}

function PageLoading() {
  return <div className="min-h-screen flex items-center justify-center"><Loader2 className="size-6 animate-spin text-muted-foreground" /></div>;
}

// Unsaved edits are asked about before a page goes away (lib/leaveGuard).
if (typeof window !== "undefined") installLeaveGuard();

function Router() {
  // A page that breaks takes only itself down, and leaving it clears the
  // error (audit 2026-10-20, G37); the boundary in App() is the last resort.
  const [path] = useLocation();
  return (
    <ErrorBoundary resetKey={path} inline>
    <Suspense fallback={<PageLoading />}>
    <Switch>
      {/* "/" is the one home page (U33, X6.3; 2026-11-08), opening on the
          view the person picked with "Set as home" (stored on the server).
          /dashboard is its Pipeline view now. See lib/retiredRoutes. */}
      <Route path="/"><AuthGate><Home /></AuthGate></Route>
      <Route path="/dashboard"><AuthGate><RetiredRedirect from="/dashboard" /></AuthGate></Route>
      <Route path="/inbox"><AuthGate><RetiredRedirect from="/inbox" /></AuthGate></Route>
      <Route path="/mailbox"><AuthGate><RetiredRedirect from="/mailbox" /></AuthGate></Route>
      <Route path="/calendar"><MovedToTab from="/calendar" /></Route>
      <Route path="/leads"><MovedToTab from="/leads" /></Route>
      {/* The Prospects LIST is retired (phase 5 item 2, 2026-10-27): it and
          People both listed prospects.list, and People is the superset. The
          DETAIL page stays — every person deep link, ContactRedirect
          included, resolves to /prospects/:id. See lib/retiredRoutes. */}
      <Route path="/prospects"><AuthGate><RetiredRedirect from="/prospects" /></AuthGate></Route>
      <Route path="/prospects/:id"><AuthGate><ProspectDetail /></AuthGate></Route>
      <Route path="/find-prospects"><AuthGate><FindProspects /></AuthGate></Route>
      {/* Retired 2026-08-17 (owner: one location for every person record).
          Both routes resolve to People — /contacts/:id lands on the contact's
          linked PERSON so old deep links keep working. See ContactRedirect. */}
      <Route path="/contacts"><AuthGate><ContactRedirect /></AuthGate></Route>
      <Route path="/contacts/:id"><AuthGate><ContactRedirect /></AuthGate></Route>
      {/* The legacy Accounts list and AccountDetail page were a second company
          surface over the same rows Companies / CompanyProfile render.
          Retired in phase 5 (2026-09-02); ids are preserved in the redirect. */}
      <Route path="/accounts"><AuthGate><AccountRedirect /></AuthGate></Route>
      <Route path="/accounts/:id"><AuthGate><AccountRedirect /></AuthGate></Route>
      <Route path="/leads/:id"><AuthGate><LeadDetail /></AuthGate></Route>
      <Route path="/opportunities/:id"><AuthGate><OpportunityDetail /></AuthGate></Route>
      <Route path="/agreements/:id"><AuthGate><AgreementRedirect /></AuthGate></Route>
      <Route path="/pipeline"><AuthGate><Pipeline /></AuthGate></Route>
      <Route path="/settings/pipelines"><MovedToSettings from="/settings/pipelines" /></Route>
      <Route path="/settings/linkedin-limits"><MovedToSettings from="/settings/linkedin-limits" /></Route>
      <Route path="/forecast"><AuthGate><RetiredRedirect from="/forecast" /></AuthGate></Route>
      <Route path="/sequences"><AuthGate><RetiredRedirect from="/sequences" /></AuthGate></Route>
      <Route path="/sequences/:id/canvas"><AuthGate><RetiredRedirect from="/sequences/:id/canvas" /></AuthGate></Route>
      <Route path="/email-analytics"><MovedToTab from="/email-analytics" /></Route>
      <Route path="/email-suppressions"><MovedToSettings from="/email-suppressions" /></Route>
      <Route path="/sending-accounts"><MovedToSettings from="/sending-accounts" /></Route>
      <Route path="/sender-pools"><MovedToSettings from="/sender-pools" /></Route>
      <Route path="/social"><AuthGate><Social /></AuthGate></Route>
      {/* The legacy Broadcasts page is retired (phase 5 item 2, 2026-10-27).
          It never sent — Launch only ticked a checklist — and it had no detail
          route, so there is no id to carry: every bookmark of it is this one
          path. Lands on the engine's campaign list. See lib/retiredRoutes. */}
      <Route path="/campaigns"><AuthGate><RetiredRedirect from="/campaigns" /></AuthGate></Route>
      <Route path="/customers"><AuthGate><Customers /></AuthGate></Route>
      <Route path="/renewals"><AuthGate><Renewals /></AuthGate></Route>
      <Route path="/qbrs"><AuthGate><QBRs /></AuthGate></Route>
      {/* One task page (R72, X6.3; 2026-11-08): /tasks folded into /v2/tasks. See lib/retiredRoutes. */}
      <Route path="/tasks"><AuthGate><RetiredRedirect from="/tasks" /></AuthGate></Route>
      <Route path="/workflows"><AuthGate><Workflows /></AuthGate></Route>
      <Route path="/dashboards"><MovedToTab from="/dashboards" /></Route>
      <Route path="/reports"><MovedToTab from="/reports" /></Route>
      {/* "Home 2" was a second home page over workspace.summary; the v2 home
          at /v2/home replaces it (phase 5 item 2, 2026-10-27). */}
      <Route path="/dashboard-home2"><AuthGate><RetiredRedirect from="/dashboard-home2" /></AuthGate></Route>
      <Route path="/products"><AuthGate><Products /></AuthGate></Route>
      <Route path="/products/:id"><AuthGate><ProductDetail /></AuthGate></Route>
      <Route path="/quotes"><AuthGate><RetiredRedirect from="/quotes" /></AuthGate></Route>
      <Route path="/territories"><MovedToSettings from="/territories" /></Route>
      <Route path="/team"><MovedToSettings from="/team" /></Route>
      <Route path="/audit"><MovedToSettings from="/audit" /></Route>
      {/* Engines, queues, browser errors and slow queries, for admins (F49). */}
      <Route path="/engine-status"><MovedToSettings from="/engine-status" /></Route>
      <Route path="/scim"><MovedToSettings from="/scim" /></Route>
      <Route path="/lead-scoring"><MovedToSettings from="/lead-scoring" /></Route>
      <Route path="/lead-routing"><MovedToSettings from="/lead-routing" /></Route>
      <Route path="/research-pipeline"><AuthGate><ResearchPipeline /></AuthGate></Route>
      <Route path="/pipeline-alerts"><AuthGate><PipelineAlerts /></AuthGate></Route>
      <Route path="/quota"><MovedToTab from="/quota" /></Route>
      <Route path="/custom-fields"><MovedToSettings from="/custom-fields" /></Route>
      <Route path="/email-builder"><AuthGate><EmailBuilder /></AuthGate></Route>
      <Route path="/email-builder/:id"><AuthGate><EmailBuilder /></AuthGate></Route>
      <Route path="/snippets"><AuthGate><Snippets /></AuthGate></Route>
      <Route path="/brand-voice"><MovedToSettings from="/brand-voice" /></Route>
      <Route path="/personas"><AuthGate><Personas /></AuthGate></Route>
      {/* Research (phase 1, 2026-10-14): markets, then sectors. */}
      <Route path="/research"><AuthGate><ResearchHome /></AuthGate></Route>
      <Route path="/research/markets/:id/report/:section"><AuthGate><ResearchReport /></AuthGate></Route>
      <Route path="/research/markets/:id/report"><AuthGate><ResearchReport /></AuthGate></Route>
      <Route path="/research/sectors/:id/report"><AuthGate><ResearchSectorReport /></AuthGate></Route>
      <Route path="/research/markets/:id"><AuthGate><ResearchMarket /></AuthGate></Route>
      <Route path="/research/sectors/:id"><AuthGate><ResearchSector /></AuthGate></Route>
      <Route path="/research/runs/:id"><AuthGate><ResearchRun /></AuthGate></Route>
      <Route path="/prompt-templates"><MovedToSettings from="/prompt-templates" /></Route>
      <Route path="/import"><AuthGate><ImportContacts /></AuthGate></Route>
      <Route path="/connected-accounts"><MovedToSettings from="/connected-accounts" /></Route>
      <Route path="/unified-inbox"><AuthGate><RetiredRedirect from="/unified-inbox" /></AuthGate></Route>
      <Route path="/data-health"><AuthGate><DataHealth /></AuthGate></Route>
      {/* Segments and Auto-enroll rules are tabs of Lists (2026-12-07); a segment's own page keeps its address. */}
      <Route path="/segments"><MovedToTab from="/segments" /></Route>
      <Route path="/segments/:id"><AuthGate><Segments /></AuthGate></Route>
      <Route path="/segment-rules"><MovedToTab from="/segment-rules" /></Route>
      <Route path="/settings"><AuthGate><Settings /></AuthGate></Route>
      <Route path="/v2/settings/:section?"><AuthGate><SettingsHub /></AuthGate></Route>
      <Route path="/notification-prefs"><MovedToSettings from="/notification-prefs" /></Route>
      <Route path="/proposals"><AuthGate><Proposals /></AuthGate></Route>
      {/* Before /proposals/:id, which would take "library" as an id. */}
      <Route path="/proposals/library"><AuthGate><ProposalLibrary /></AuthGate></Route>
      <Route path="/proposals/:id"><AuthGate><ProposalDetail /></AuthGate></Route>
      <Route path="/are"><AuthGate><AREHub /></AuthGate></Route>
      <Route path="/are/performance"><MovedToTab from="/are/performance" /></Route>
      <Route path="/are/icp"><AuthGate><AREIcpAgent /></AuthGate></Route>
      <Route path="/are/campaigns"><AuthGate><ARECampaigns /></AuthGate></Route>
      <Route path="/playbooks"><AuthGate><Playbooks /></AuthGate></Route>
      <Route path="/are/campaigns/:id"><AuthGate><ARECampaignDetail /></AuthGate></Route>
      <Route path="/are/approvals"><AuthGate><AREApprovals /></AuthGate></Route>
      <Route path="/are/prospects/:id"><AuthGate><AREProspectRedirect /></AuthGate></Route>
      <Route path="/are/settings"><AuthGate><ARESettings /></AuthGate></Route>
      <Route path="/p/:token"><ProposalPortal /></Route>
      <Route path="/sign/:token"><AgreementSign /></Route>
      {/* The Claude connector's OAuth consent: sign in first, then choose (follow-up to step 6). */}
      <Route path="/oauth/authorize"><AuthGate><OAuthAuthorize /></AuthGate></Route>
      <Route path="/invite/accept"><InviteAccept /></Route>
      <Route path="/join"><JoinViaLink /></Route>

      {/*
        The redesigned sidebar's pages live under /v2. None of them is a
        placeholder any more (audit G67, 2026-11-07: this comment said they
        were). The /v2 prefix is kept although most v1 pages are retired:
        renaming would break bookmarks, emailed links, help articles and tour
        anchors for a cosmetic gain. Where a v1 page and a v2 page still both
        route, each pair is recorded with its reason in server/deadCode.test.ts
        (ROUTE_PAIRS).
      */}
      <Route path="/v2/home"><AuthGate><Home /></AuthGate></Route>
      <Route path="/v2/library"><AuthGate><Library /></AuthGate></Route>
      <Route path="/v2/ai-assistant"><AuthGate><AIAssistant /></AuthGate></Route>
      <Route path="/v2/people"><AuthGate><People /></AuthGate></Route>
      {/* Companies' Mindmaps tab (2026-12-07) is named before a company's own page, which keeps /v2/companies/:id. */}
      <Route path="/v2/companies/relationships"><AuthGate><CompaniesHub tab="relationships" /></AuthGate></Route>
      <Route path="/v2/companies/mindmaps"><AuthGate><CompaniesHub tab="mindmaps" /></AuthGate></Route>
      <Route path="/v2/companies/:id"><AuthGate><CompanyProfile /></AuthGate></Route>
      <Route path="/v2/companies"><AuthGate><CompaniesHub /></AuthGate></Route>
      {/* Lists' tabs (2026-12-07) are named before a list's own page, which keeps /v2/lists/:id. */}
      <Route path="/v2/lists/segments"><AuthGate><ListsHub tab="segments" /></AuthGate></Route>
      <Route path="/v2/lists/auto-enroll"><AuthGate><ListsHub tab="auto-enroll" /></AuthGate></Route>
      <Route path="/v2/lists/:id"><AuthGate><ListDetail /></AuthGate></Route>
      <Route path="/v2/lists"><AuthGate><ListsHub /></AuthGate></Route>
      {/* The LinkedIn import is a tab of Data tools (2026-12-07); its ?batch= comes along. */}
      <Route path="/v2/data-enrichment/linkedin"><AuthGate><LinkedInImportRedirect /></AuthGate></Route>
      <Route path="/v2/data-enrichment"><AuthGate><DataEnrichment /></AuthGate></Route>
      <Route path="/v2/sequences/:id"><AuthGate><SequenceEditor /></AuthGate></Route>
      <Route path="/v2/sequences"><AuthGate><SequencesV2 /></AuthGate></Route>
      <Route path="/v2/emails"><AuthGate><EmailsV2 /></AuthGate></Route>
      <Route path="/v2/calls"><AuthGate><Calls /></AuthGate></Route>
      <Route path="/v2/tasks"><AuthGate><TasksV2 /></AuthGate></Route>
      <Route path="/v2/meetings/:tab?"><AuthGate><MeetingsHub /></AuthGate></Route>
      <Route path="/v2/conversations"><AuthGate><RetiredRedirect from="/v2/conversations" /></AuthGate></Route>
      <Route path="/v2/inbox"><AuthGate><InboxWorkspace /></AuthGate></Route>
      {/* One deal board (U13, X6.3; 2026-11-08): /v2/deals folded into /pipeline. See lib/retiredRoutes. */}
      <Route path="/v2/deals"><AuthGate><RetiredRedirect from="/v2/deals" /></AuthGate></Route>
      <Route path="/v2/workflows"><AuthGate><WorkflowsV2 /></AuthGate></Route>
      {/* The Email tab is the Email section of Overview (2026-12-07). */}
      <Route path="/v2/analytics/email"><MovedToTab from="/v2/analytics/email" /></Route>
      <Route path="/v2/analytics/:tab?"><AuthGate><AnalyticsHub /></AuthGate></Route>
      <Route path="/v2/inbound/:tab?"><AuthGate><InboundHub /></AuthGate></Route>
      <Route path="/v2/website-visitors"><MovedToTab from="/v2/website-visitors" /></Route>
      <Route path="/v2/forms"><MovedToTab from="/v2/forms" /></Route>
      <Route path="/f/:publicId"><PublicForm /></Route>
      <Route path="/b/:slug"><BookingPage /></Route>
      {/* A proposal email's time links (2026-10-06): public, books only on Confirm. */}
      <Route path="/m/:token"><MeetingPickPage /></Route>
      {/* A booking's own page (F47): reschedule, cancel, or save the .ics. Public, token-gated. */}
      <Route path="/m/b/:token"><BookingManagePage /></Route>
      <Route path="/l/:slug"><LandingPage /></Route>
      {/* PUBLIC by necessity — the visitor cannot sign in, that is why they
          are here. No AuthGate. */}
      <Route path="/reset-password"><ResetPassword /></Route>
      {/* PUBLIC too: the link to a new sign-in email may open in a browser that is not signed in (G32). */}
      <Route path="/confirm-email"><ConfirmEmail /></Route>
      {/* PUBLIC too: a new account's confirmation link (F1) may open where nobody is signed in. */}
      <Route path="/verify-email"><VerifyEmail /></Route>
      <Route path="/c/:slug"><ChatPage /></Route>
      <Route path="/v2/landing-pages"><MovedToTab from="/v2/landing-pages" /></Route>
      <Route path="/v2/chat"><MovedToTab from="/v2/chat" /></Route>
      {/* Saved People / Companies were Lists filtered by type — folded into Lists (phase 4, 2026-09-02); the type survives the redirect. */}
      <Route path="/v2/saved-people"><AuthGate><SavedRedirect entityType="people" /></AuthGate></Route>
      <Route path="/v2/saved-companies"><AuthGate><SavedRedirect entityType="companies" /></AuthGate></Route>
      <Route path="/v2/deliverability"><MovedToSettings from="/v2/deliverability" /></Route>
      <Route path="/help"><AuthGate><HelpCenter /></AuthGate></Route>
      {/* Article cards in the Help Center have always linked here; the route
          was never registered, so all 39 articles 404'd. */}
      <Route path="/help/articles/:slug"><AuthGate><HelpArticle /></AuthGate></Route>
      <Route path="/tour-builder"><AuthGate><TourBuilder /></AuthGate></Route>
      {/* A tab of Companies since 2026-12-07; a map's canvas keeps /mindmaps/:id. */}
      <Route path="/mindmaps"><MovedToTab from="/mindmaps" /></Route>
      <Route path="/mindmaps/:id"><AuthGate><MindmapCanvas /></AuthGate></Route>
      <Route path="/404"><UnknownAddress /></Route>
      <Route><UnknownAddress /></Route>
    </Switch>
    </Suspense>
    </ErrorBoundary>
  );
}

function App() {
  return (
    <ErrorBoundary>
      <ThemeProvider defaultTheme="light" switchable={true}>
        {/* One provider for the whole app so Radix can share hover state.
            delayDuration: a tooltip that fires on every glance is a strobe;
            lingering is the "I'm not sure" signal worth answering.
            skipDelayDuration: once one HAS opened, the next shows instantly —
            which is what makes scanning down the sidebar to learn the app feel
            fluid instead of making you wait at every single item.
            Components needing instant tooltips (the collapsed icon rail) still
            declare their own nested provider and override this. */}
        <TooltipProvider delayDuration={300} skipDelayDuration={400}>
          <Wouter hook={useGuardedLocation}>
          <TourEngineProvider>
            {/* Backs useConfirm() — the in-app replacement for native confirm() */}
            <ConfirmProvider>
              <Toaster />
              {/* "Velocity was updated": a tab on an older build offers Reload (2026-12-08). */}
              <UpdateBar />
              <Router />
              {/* Inside TourEngineProvider — Elsie hands tours to it. */}
              <ElsieController />
              {/* The email box an address on a person's page opens. */}
              <WriteEmailHost />
            </ConfirmProvider>
          </TourEngineProvider>
          </Wouter>
        </TooltipProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );
}

export default App;
