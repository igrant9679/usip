/**
 * /reset-password?token=… — where the emailed reset link lands.
 *
 * PUBLIC: routed outside AuthGate, because the whole point is that the visitor
 * cannot sign in. It reads the token from the query string, takes a new
 * password, and on success sends them to the sign-in form.
 *
 * It deliberately does NOT log the user in. The server issues no session here:
 * an account with an authenticator app must still pass it, and a reset that
 * signed you straight in would be a way around MFA.
 *
 * A link that has run out takes the form away and says where to get another:
 * typing the password again can't help (2026-12-31).
 */
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Bad, GoTo, Good, linkPagePrimary } from "@/components/usip/LinkPage";
import { Eye, EyeOff, Loader2, KeyRound } from "lucide-react";
import { usePageTitle } from "@/lib/usePageTitle";

const NEW_LINK = "Press Forgot password? on the sign-in page to get a new one.";

export default function ResetPassword() {
  usePageTitle("Choose a new password");
  const token = new URLSearchParams(window.location.search).get("token") ?? "";

  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [show, setShow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Used, run out or not ours. */
  const [dead, setDead] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (password.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }
    if (password !== confirm) {
      setError("Those passwords don't match.");
      return;
    }
    setLoading(true);
    try {
      const res = await fetch("/api/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ token, password }),
        credentials: "include",
      });
      const data = await res.json().catch(() => ({}));
      // The password's own rule was checked above, so a 400 is about the link.
      if (res.status === 400) {
        setDead(data.error ?? "That reset link is invalid or has expired.");
        return;
      }
      if (!res.ok) {
        setError(data.error ?? "Could not reset your password. Request a new link and try again.");
        return;
      }
      setDone(true);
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
            <svg aria-hidden="true" className="size-6 text-[#60A5FA] shrink-0" viewBox="0 0 24 24" fill="currentColor"><path d="M13 2L4.09 12.97 12 12l-1 9 8.91-10.97L12 11l1-9z" /></svg>
            <h1 className="text-3xl font-bold tracking-tight text-white">Velocity</h1>
          </div>
          <p className="text-[#A5B4FC] text-sm tracking-wide">Choose a new password</p>
        </div>

        {!token ? (
          <div className="space-y-4">
            <Bad>Part of this link is missing. Open it from the email again. {NEW_LINK}</Bad>
            <GoTo label="Go to sign in" />
          </div>
        ) : dead ? (
          <div className="space-y-4">
            <Bad>{dead} {NEW_LINK}</Bad>
            <GoTo label="Go to sign in" />
          </div>
        ) : done ? (
          <div className="space-y-4">
            <Good>Your password has been changed. Sign in with it now.</Good>
            <GoTo label="Go to sign in" />
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="new-password" className="text-white/80">New password</Label>
              <div className="relative">
                <Input
                  id="new-password"
                  type={show ? "text" : "password"}
                  placeholder="At least 8 characters"
                  value={password}
                  onChange={(e) => { setPassword(e.target.value); setError(null); }}
                  autoComplete="new-password"
                  className="bg-white/10 border-white/20 text-white placeholder:text-white/30 focus:border-primary pr-10"
                  disabled={loading}
                  autoFocus
                />
                <button aria-label={show ? "Hide password" : "Show password"}
                  type="button"
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-white/40 hover:text-white/70"
                  onClick={() => setShow((v) => !v)}
                >
                  {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="confirm-password" className="text-white/80">Confirm password</Label>
              <Input
                id="confirm-password"
                type={show ? "text" : "password"}
                placeholder="Type it again"
                value={confirm}
                onChange={(e) => { setConfirm(e.target.value); setError(null); }}
                autoComplete="new-password"
                className="bg-white/10 border-white/20 text-white placeholder:text-white/30 focus:border-primary"
                disabled={loading}
              />
            </div>
            {error && <Bad>{error}</Bad>}
            <Button
              type="submit"
              className={linkPagePrimary}
              disabled={loading}
            >
              {loading
                ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Saving…</>
                : <><KeyRound className="mr-2 h-4 w-4" /> Set new password</>}
            </Button>
          </form>
        )}
      </div>
    </div>
  );
}
