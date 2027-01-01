/**
 * /invite/accept — the page an invitation email opens.
 *
 * 1. Read ?token= and ask team.acceptInvitePreview (public) which workspace,
 *    role and address it is for, and whether that address has an account.
 * 2. Somebody new creates a password here and is in: /api/auth/register claims
 *    the invitation with it.
 * 3. Somebody who already has an account signs in (they come back here) and
 *    presses Accept invitation. They are never asked for a new password:
 *    until 2026-12-12 they were, told it was saved, and never joined.
 * 4. Somebody signed in to an account with no password may set one, or skip,
 *    and is then joined.
 * Joining is team.finaliseAcceptance, and it opens the workspace they joined.
 */
import { useEffect, useState } from "react";
import { useLocation } from "wouter";
import { trpc } from "@/lib/trpc";
import { useAuth } from "@/_core/hooks/useAuth";
import { Reconnecting } from "@/components/usip/Reconnecting";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { usePageTitle } from "@/lib/usePageTitle";
import { setActiveWorkspaceId } from "@/lib/activeWorkspace";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Loader2, CheckCircle2, XCircle, Building2, UserCheck, Eye, EyeOff, Lock, SkipForward } from "lucide-react";

const ROLE_LABELS: Record<string, string> = {
  super_admin: "Super Admin",
  admin: "Admin",
  manager: "Manager",
  rep: "Sales Rep",
};

/** The server's own answer about this invitation. Anything else is a hiccup, and trying again may work. */
const isAnswer = (code?: string) => !!code && ["BAD_REQUEST", "NOT_FOUND", "FORBIDDEN", "CONFLICT"].includes(code);

export default function InviteAccept() {
  usePageTitle("Accept invitation");
  const [, navigate] = useLocation();
  const { user, loading: authLoading, logout, unreachable, refresh } = useAuth();

  // Extract token from URL
  const params = new URLSearchParams(window.location.search);
  const token = params.get("token") ?? "";

  // Step 1: preview query (public — always runs)
  const previewQuery = trpc.team.acceptInvitePreview.useQuery(
    { token },
    {
      enabled: !!token,
      retry: false,
    },
  );

  // Step 2: password-creation state
  // "pending" = show form, "done" = password saved or skipped, proceed to finalise.
  // After native registration we reload back here with ?setup=done so the
  // (now signed-in) page skips straight to finalise instead of re-prompting.
  const [passwordStep, setPasswordStep] = useState<"pending" | "done">(
    () => (params.get("setup") === "done" ? "done" : "pending"),
  );
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);

  // Native registration (replaces the removed OAuth portal). A brand-new
  // invitee has a placeholder user with no password; /api/auth/register
  // upgrades it in place (sets password, keeps the membership) and issues the
  // session cookie. We then reload back here authenticated to finalise.
  const [registering, setRegistering] = useState(false);
  const [accountExists, setAccountExists] = useState(false);

  async function registerAndJoin() {
    setPasswordError(null);
    setAccountExists(false);
    if (password.length < 8) {
      setPasswordError("Password must be at least 8 characters.");
      return;
    }
    if (password !== confirmPassword) {
      setPasswordError("Passwords do not match.");
      return;
    }
    const inviteEmail = previewQuery.data?.userEmail;
    if (!inviteEmail) {
      setPasswordError("This invite is missing an email address. Ask your admin to resend it.");
      return;
    }
    setRegistering(true);
    try {
      // The invite token goes with the registration: register only touches an
      // existing (placeholder) account when it carries that account's own
      // invite token, and doing so accepts the invitation and spends the token
      // (audit 2026-10-20, C2). So this page's preview cannot load again
      // afterwards — go straight into the workspace instead of back here.
      const returnTo = "/";
      const res = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        credentials: "include",
        body: JSON.stringify({ email: inviteEmail, password, returnPath: returnTo, inviteToken: token }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status === 409) setAccountExists(true);
        setPasswordError(data.error ?? "Could not create your account. Please try again.");
        return;
      }
      // Session cookie set — reload to the invite page (now authenticated) to finalise.
      window.location.href = data.redirect ?? returnTo;
    } catch {
      setPasswordError("Network error. Please check your connection and try again.");
    } finally {
      setRegistering(false);
    }
  }

  const setInvitePasswordMutation = trpc.team.setInvitePassword.useMutation({
    onSuccess: () => {
      setPasswordStep("done");
    },
    onError: (err) => {
      setPasswordError(err.message);
    },
  });

  const [finalised, setFinalised] = useState(false);
  const [finalResult, setFinalResult] = useState<{ workspaceName: string; role: string } | null>(null);
  const [finaliseError, setFinaliseError] = useState<string | null>(null);
  const [mayRetry, setMayRetry] = useState(false);
  const [autoFinaliseAttempted, setAutoFinaliseAttempted] = useState(false);

  // Step 3: finalise mutation (protected — only called after password step for new invites)
  const finaliseMutation = trpc.team.finaliseAcceptance.useMutation({
    onSuccess: (data) => {
      // Open the workspace they just joined, not whichever they were last in.
      setActiveWorkspaceId(data.workspaceId);
      setFinalised(true);
      setFinalResult({ workspaceName: data.workspaceName, role: data.role });
    },
    onError: (err) => {
      setFinaliseError(err.message);
      setMayRetry(!isAnswer(err.data?.code));
    },
  });

  // Somebody who signs in to Velocity already: no password step, they accept.
  const hasAccount = previewQuery.data?.hasAccount === true;

  // After the password step (set or skipped), join. Somebody with an account
  // has no such step and presses Accept invitation themselves.
  useEffect(() => {
    if (
      !authLoading &&
      user &&
      token &&
      !finalised &&
      !autoFinaliseAttempted &&
      !finaliseMutation.isPending &&
      previewQuery.data &&
      passwordStep === "done"
    ) {
      setAutoFinaliseAttempted(true);
      finaliseMutation.mutate({ token });
    }
  }, [authLoading, user, token, finalised, autoFinaliseAttempted, previewQuery.data, passwordStep]);

  // Redirect to dashboard 3 seconds after successful acceptance
  useEffect(() => {
    if (finalised) {
      const t = setTimeout(() => navigate("/"), 3000);
      return () => clearTimeout(t);
    }
  }, [finalised, navigate]);

  // ── Render states ──────────────────────────────────────────────────────────

  if (!token) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background p-4">
        <Card className="w-full max-w-md">
          <CardHeader className="text-center">
            <XCircle className="mx-auto h-12 w-12 text-destructive mb-2" />
            <CardTitle role="heading" aria-level={1}>Invalid Invite Link</CardTitle>
            <CardDescription>Part of this link is missing. Open it from your invitation email again.</CardDescription>
          </CardHeader>
          <CardContent className="text-center">
            <Button variant="outline" onClick={() => navigate("/")}>Go to sign in</Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  // Someone signed in already would be offered a new password (2026-12-27).
  if (unreachable) return <Reconnecting onRetry={() => void refresh()} />;

  if (previewQuery.isLoading || authLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (previewQuery.error) {
    const msg = previewQuery.error.message;
    // A hiccup used to be told as a bad invitation, with "ask for a new one".
    if (!isAnswer(previewQuery.error.data?.code)) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-background p-4">
          <Card className="w-full max-w-md">
            <CardHeader className="text-center">
              <CardTitle role="heading" aria-level={1}>We couldn't check your invitation</CardTitle>
              <CardDescription>Velocity isn't answering right now, so we can't tell yet. Try again in a moment.</CardDescription>
            </CardHeader>
            <CardContent className="text-center">
              <Button onClick={() => void previewQuery.refetch()} disabled={previewQuery.isFetching}>
                {previewQuery.isFetching ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Checking…</> : "Try again"}
              </Button>
            </CardContent>
          </Card>
        </div>
      );
    }
    return (
      <div className="min-h-screen flex items-center justify-center bg-background p-4">
        <Card className="w-full max-w-md">
          <CardHeader className="text-center">
            <XCircle className="mx-auto h-12 w-12 text-destructive mb-2" />
            <CardTitle role="heading" aria-level={1}>Invite Link Problem</CardTitle>
            <CardDescription>{msg}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4 text-center text-sm text-muted-foreground">
            <p>If you've already joined, sign in as usual. If not, ask your workspace administrator for a new invitation.</p>
            <Button variant="outline" onClick={() => navigate("/")}>Go to sign in</Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  // Successful finalisation (or password-setup-only redirect)
  if (finalised && finalResult) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background p-4">
        <Card className="w-full max-w-md">
          <CardHeader className="text-center">
            <CheckCircle2 className="mx-auto h-12 w-12 text-green-500 mb-2" />
            <CardTitle role="heading" aria-level={1}>
              {`Welcome to ${finalResult.workspaceName}!`}
            </CardTitle>
            <CardDescription>
              You have successfully joined as a{" "}
              <strong>{ROLE_LABELS[finalResult.role] ?? finalResult.role}</strong>.
              {" "}Redirecting you to the dashboard…
            </CardDescription>
          </CardHeader>
          <CardContent className="flex justify-center">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </CardContent>
        </Card>
      </div>
    );
  }

  // Finalise error (e.g., email mismatch)
  if (finaliseError) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background p-4">
        <Card className="w-full max-w-md">
          <CardHeader className="text-center">
            <XCircle className="mx-auto h-12 w-12 text-destructive mb-2" />
            <CardTitle role="heading" aria-level={1}>Could Not Accept Invitation</CardTitle>
            <CardDescription>{finaliseError}</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap justify-center gap-2">
            {mayRetry && <Button onClick={() => { setFinaliseError(null); finaliseMutation.mutate({ token }); }}>Try again</Button>}
            <Button variant="outline" onClick={() => navigate("/")}>
              Go to Dashboard
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  // Auto-finalising in progress (user is signed in, mutation is running)
  if (user && finaliseMutation.isPending) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="text-center space-y-3">
          <Loader2 className="mx-auto h-8 w-8 animate-spin text-primary" />
          <p className="text-sm text-muted-foreground">Accepting your invitation…</p>
        </div>
      </div>
    );
  }

  const preview = previewQuery.data!;
  const returnPath = `/invite/accept?token=${encodeURIComponent(token)}`;
  // Only the invited address can accept, so say which account this is now
  // instead of letting them press Accept and be refused.
  const wrongAccount = !!user && !!preview.userEmail && user.email?.toLowerCase() !== preview.userEmail.toLowerCase();

  // ── Password creation step (shown after sign-in, before finalise) ──────────
  if (user && !wrongAccount && !hasAccount && passwordStep === "pending") {
    const handleSetPassword = () => {
      setPasswordError(null);
      if (password.length < 8) {
        setPasswordError("Password must be at least 8 characters.");
        return;
      }
      if (password !== confirmPassword) {
        setPasswordError("Passwords do not match.");
        return;
      }
      setInvitePasswordMutation.mutate({ token, password });
    };

    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-background to-muted/30 p-4">
        <Card className="w-full max-w-md shadow-lg">
          <CardHeader className="text-center pb-2">
            <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-full bg-primary/10">
              <Lock className="h-7 w-7 text-primary" />
            </div>
            <CardTitle role="heading" aria-level={1} className="text-2xl">
              Create Your Password
            </CardTitle>
            <CardDescription className="text-base mt-1">
              Set a password for your account so you can sign in.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5 pt-4">
            <div className="space-y-2">
              <Label htmlFor="invite-password">Password</Label>
              <div className="relative">
                <Input
                  id="invite-password"
                  type={showPassword ? "text" : "password"}
                  placeholder="At least 8 characters"
                  value={password}
                  onChange={(e) => { setPassword(e.target.value); setPasswordError(null); }}
                  className="pr-10"
                  autoComplete="new-password"
                />
                <button aria-label={showPassword ? "Hide password" : "Show password"}
                  type="button"
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  onClick={() => setShowPassword((v) => !v)}
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              {/* Password strength indicator */}
              {password.length > 0 && (() => {
                const hasLength = password.length >= 8;
                const hasUpper = /[A-Z]/.test(password);
                const hasLower = /[a-z]/.test(password);
                const hasNumber = /[0-9]/.test(password);
                const hasSymbol = /[^A-Za-z0-9]/.test(password);
                const score = [hasLength, hasUpper, hasLower, hasNumber, hasSymbol].filter(Boolean).length;
                const label = score <= 2 ? "Weak" : score <= 3 ? "Fair" : "Strong";
                const barColor = score <= 2 ? "bg-red-500" : score <= 3 ? "bg-amber-500" : "bg-emerald-500";
                const textColor = score <= 2 ? "text-red-600 dark:text-red-400" : score <= 3 ? "text-amber-700 dark:text-amber-400" : "text-emerald-700 dark:text-emerald-400";
                const widthClass = score <= 2 ? "w-1/3" : score <= 3 ? "w-2/3" : "w-full";
                return (
                  <div className="mt-2 space-y-1">
                    <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden">
                      <div className={`h-full rounded-full transition-all duration-300 ${barColor} ${widthClass}`} />
                    </div>
                    <p className={`text-xs font-medium ${textColor}`}>{label} password</p>
                  </div>
                );
              })()}
            </div>
            <div className="space-y-2">
              <Label htmlFor="invite-confirm-password">Confirm password</Label>
              <Input
                id="invite-confirm-password"
                type={showPassword ? "text" : "password"}
                placeholder="Re-enter your password"
                value={confirmPassword}
                onChange={(e) => { setConfirmPassword(e.target.value); setPasswordError(null); }}
                autoComplete="new-password"
              />
            </div>
            {passwordError && (
              <p className="text-sm text-destructive">{passwordError}</p>
            )}
            <Button
              className="w-full"
              onClick={handleSetPassword}
              disabled={setInvitePasswordMutation.isPending || !password}
            >
              {setInvitePasswordMutation.isPending ? (
                <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Saving…</>
              ) : (
                "Set password & continue"
              )}
            </Button>
            <Button
              variant="ghost"
              className="w-full text-muted-foreground"
              onClick={() => setPasswordStep("done")}
              disabled={setInvitePasswordMutation.isPending}
            >
              <SkipForward className="mr-2 h-4 w-4" />
              Skip for now
            </Button>
            <p className="text-center text-xs text-muted-foreground">
              You can always set or change your password later in your account settings.
            </p>
          </CardContent>
        </Card>
      </div>
    );
  }

  // ── Main invite card (not yet signed in) ──────────────────────────────────
  const expiresAt = preview.expiresAt ? new Date(preview.expiresAt) : null;
  const hoursLeft = expiresAt
    ? Math.max(0, Math.round((expiresAt.getTime() - Date.now()) / 3_600_000))
    : null;

  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-background to-muted/30 p-4">
      <Card className="w-full max-w-md shadow-lg">
        <CardHeader className="text-center pb-2">
          <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-full bg-primary/10">
            <Building2 className="h-7 w-7 text-primary" />
          </div>
          <CardTitle role="heading" aria-level={1} className="text-2xl">
            You're Invited!
          </CardTitle>
          <CardDescription className="text-base mt-1">
            You have been invited to join{" "}
            <strong className="text-foreground">{preview.workspaceName}</strong>
          </CardDescription>
        </CardHeader>

        <CardContent className="space-y-5 pt-4">
          {/* Role badge */}
          <div className="flex items-center justify-center gap-2">
            <UserCheck className="h-4 w-4 text-muted-foreground" />
            <span className="text-sm text-muted-foreground">Your role:</span>
            <Badge variant="secondary" className="text-sm font-medium">
              {ROLE_LABELS[preview.role] ?? preview.role}
            </Badge>
          </div>

          {/* Invited email */}
          {preview.userEmail && (
            <p className="text-center text-sm text-muted-foreground">
              This invite was sent to{" "}<span className="font-medium text-foreground">{preview.userEmail}</span>.
              {wrongAccount
                ? <> You're signed in as <span className="font-medium text-foreground">{user?.email}</span>.</>
                : user ? null : " Please sign in with that email address."}
            </p>
          )}

          {/* Expiry warning */}
          {hoursLeft !== null && hoursLeft <= 48 && (
            <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-center text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
              {hoursLeft === 0
                ? "This link has just expired."
                : `This link expires in ${hoursLeft} hour${hoursLeft === 1 ? "" : "s"}.`}
            </div>
          )}

          {/* CTA */}
          {user && wrongAccount ? (
            <Button className="w-full" variant="outline" disabled={authLoading}
              onClick={() => { void logout().then(() => { window.location.href = `/?returnPath=${encodeURIComponent(returnPath)}`; }); }}>
              Sign in as {preview.userEmail}
            </Button>
          ) : user ? (
            <Button
              className="w-full"
              onClick={() => finaliseMutation.mutate({ token })}
              disabled={finaliseMutation.isPending}
            >
              {finaliseMutation.isPending ? (
                <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Accepting…</>
              ) : (
                "Accept invitation"
              )}
            </Button>
          ) : accountExists || hasAccount ? (
            // Email already has a real account — they should sign in, not register.
            <div className="space-y-3">
              <p className="text-center text-sm text-muted-foreground">
                You already have an account. Sign in to accept this invitation. If you've never set a password,
                choose "Forgot password?" on the sign-in page and we'll email you a link.
              </p>
              <Button className="w-full" onClick={() => navigate(`/?returnPath=${encodeURIComponent(returnPath)}`)}>
                Sign in
              </Button>
            </div>
          ) : (
            // Brand-new invitee: set a password to create the account and join.
            <div className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="join-password">Create a password</Label>
                <div className="relative">
                  <Input
                    id="join-password"
                    type={showPassword ? "text" : "password"}
                    placeholder="At least 8 characters"
                    value={password}
                    onChange={(e) => { setPassword(e.target.value); setPasswordError(null); }}
                    className="pr-10"
                    autoComplete="new-password"
                  />
                  <button aria-label={showPassword ? "Hide password" : "Show password"}
                    type="button"
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                    onClick={() => setShowPassword((v) => !v)}
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="join-confirm">Confirm password</Label>
                <Input
                  id="join-confirm"
                  type={showPassword ? "text" : "password"}
                  placeholder="Re-enter your password"
                  value={confirmPassword}
                  onChange={(e) => { setConfirmPassword(e.target.value); setPasswordError(null); }}
                  autoComplete="new-password"
                />
              </div>
              {passwordError && <p className="text-sm text-destructive">{passwordError}</p>}
              <Button className="w-full" onClick={registerAndJoin} disabled={registering || !password}>
                {registering ? (
                  <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Creating account…</>
                ) : (
                  "Create account & join"
                )}
              </Button>
              <p className="text-center text-xs text-muted-foreground">
                Already have an account?{" "}
                <button
                  type="button"
                  className="underline underline-offset-2 hover:text-foreground"
                  onClick={() => navigate(`/?returnPath=${encodeURIComponent(returnPath)}`)}
                >
                  Sign in instead
                </button>
              </p>
            </div>
          )}

          {user && !wrongAccount && (
            <p className="text-center text-xs text-muted-foreground">
              By accepting, you agree to join this workspace and its data policies.
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
