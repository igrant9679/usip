/**
 * /verify-email?token=… — where a new account's confirmation link lands
 * (audit 2026-10-20, F1).
 *
 * PUBLIC, like /reset-password and /confirm-email: the link may be opened in
 * a browser that is not signed in. It acts on a button press, not on load,
 * so a mail scanner that fetches the link confirms nothing.
 *
 * Each way it can end says what to do next (2026-12-30): confirmed, already
 * confirmed, run out (with a button for a new link) or a link that doesn't
 * work. They all used to be one error above a button that would fail again.
 */
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Loader2, Mail, MailCheck } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { usePageTitle } from "@/lib/usePageTitle";

type Outcome =
  | { kind: "confirmed" | "already"; email: string | null }
  /** Ours, but more than a day old: the page can send another. */
  | { kind: "expired"; message: string }
  /** Half-copied, not ours, or for an address the account no longer has: pressing again won't help. */
  | { kind: "dead"; message: string }
  /** A new link was asked for. */
  | { kind: "resent"; message: string };

const primary = "w-full bg-primary hover:bg-primary/90 text-primary-foreground font-semibold";

function Good({ children }: { children: ReactNode }) {
  return <p role="status" className="text-sm text-white/80 bg-primary/10 border border-primary/30 rounded-md px-3 py-2 break-words">{children}</p>;
}
function Bad({ children }: { children: ReactNode }) {
  return <p role="alert" className="text-sm text-red-400 bg-red-500/10 border border-red-500/20 rounded-md px-3 py-2">{children}</p>;
}
/** The home page: the app for someone signed in, the sign-in form for everyone else. */
function GoTo({ label }: { label: string }) {
  return <Button className={primary} onClick={() => { window.location.href = "/"; }}>{label}</Button>;
}

export default function VerifyEmail() {
  usePageTitle("Confirm your email");
  const token = new URLSearchParams(window.location.search).get("token") ?? "";
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  /** Something went wrong that trying again may fix. */
  const [error, setError] = useState<string | null>(null);

  const confirm = trpc.accountVerification.confirm.useMutation({
    onSuccess: (r) => setOutcome({ kind: r.already ? "already" : "confirmed", email: r.email }),
    onError: (e) => {
      if (e.data?.code === "PRECONDITION_FAILED") setOutcome({ kind: "expired", message: e.message });
      else if (e.data?.code === "BAD_REQUEST") setOutcome({ kind: "dead", message: e.message });
      else setError(e.message);
    },
  });
  const resend = trpc.accountVerification.resendFromLink.useMutation({
    onSuccess: (r) => {
      if (r.alreadyVerified) setOutcome({ kind: "already", email: null });
      else if (r.sent) setOutcome({ kind: "resent", message: r.message });
      else setError(r.message);
    },
    onError: (e) => {
      if (e.data?.code === "BAD_REQUEST") setOutcome({ kind: "dead", message: e.message });
      else setError(e.message);
    },
  });

  return (
    <div className="min-h-screen flex items-center justify-center bg-[#0F1F1B] text-[#FAF8F2] px-6">
      <div className="w-full max-w-sm space-y-6">
        <div className="space-y-1">
          <h1 className="text-3xl font-bold tracking-tight text-white">Velocity</h1>
          <p className="text-[#A5B4FC] text-sm tracking-wide">Confirm your email address</p>
        </div>
        <div className="space-y-4">
          {!token ? (
            <>
              <Bad>Part of this link is missing. Open it from the email again, or sign in and press Resend link for a new one.</Bad>
              <GoTo label="Go to sign in" />
            </>
          ) : outcome?.kind === "confirmed" ? (
            <>
              <Good>Thanks: {outcome.email ?? "your address"} is confirmed.</Good>
              <GoTo label="Go to Velocity" />
            </>
          ) : outcome?.kind === "already" ? (
            <>
              <Good>{outcome.email ?? "Your address"} is already confirmed. There's nothing more to do: go to Velocity and sign in as usual.</Good>
              <GoTo label="Go to Velocity" />
            </>
          ) : outcome?.kind === "resent" ? (
            <Good>{outcome.message}</Good>
          ) : outcome?.kind === "dead" ? (
            <>
              <Bad>{outcome.message}</Bad>
              <GoTo label="Go to sign in" />
            </>
          ) : outcome?.kind === "expired" ? (
            <>
              <Bad>{error ?? outcome.message}</Bad>
              <Button className={primary} disabled={resend.isPending} onClick={() => { setError(null); resend.mutate({ token }); }}>
                {resend.isPending
                  ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Sending…</>
                  : <><Mail className="mr-2 h-4 w-4" /> Send me a new link</>}
              </Button>
            </>
          ) : (
            <>
              {error && <Bad>{error}</Bad>}
              <Button className={primary} disabled={confirm.isPending} onClick={() => { setError(null); confirm.mutate({ token }); }}>
                {confirm.isPending
                  ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Confirming…</>
                  : <><MailCheck className="mr-2 h-4 w-4" /> Confirm my email</>}
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
