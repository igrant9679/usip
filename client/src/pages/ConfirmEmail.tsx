/**
 * /confirm-email?token=… — where the link sent to a NEW sign-in email lands
 * (audit 2026-10-20, G32). The change asked for in Settings → Profile happens
 * here, not when it was asked for, so it proves the new mailbox is theirs.
 *
 * PUBLIC, like /reset-password: the link may be opened in a browser that is
 * not signed in. It acts on a button press, not on load, so a mail scanner
 * that fetches the link changes nothing.
 *
 * A link that can't work any more leads to the place to ask again, where the
 * same button used to be offered for another failure (2026-12-31).
 */
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Bad, GoTo, Good, linkPagePrimary } from "@/components/usip/LinkPage";
import { Loader2, MailCheck } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { usePageTitle } from "@/lib/usePageTitle";

/** Where the change is asked for. Somebody who isn't signed in signs in on the way. */
const AskAgain = () => <GoTo label="Open my profile settings" to="/v2/settings/profile" />;

export default function ConfirmEmail() {
  usePageTitle("Confirm your new email");
  const token = new URLSearchParams(window.location.search).get("token") ?? "";
  const [done, setDone] = useState<string | null>(null);
  /** Used, run out or not ours: pressing again won't help. */
  const [dead, setDead] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const confirm = trpc.profile.confirmEmailChange.useMutation({
    onSuccess: (r) => setDone(r.email),
    onError: (e) => (e.data?.code === "BAD_REQUEST" ? setDead(e.message) : setError(e.message)),
  });

  return (
    <div className="min-h-screen flex items-center justify-center bg-[#0F1F1B] text-[#FAF8F2] px-6">
      <div className="w-full max-w-sm space-y-6">
        <div className="space-y-1">
          <h1 className="text-3xl font-bold tracking-tight text-white">Velocity</h1>
          <p className="text-[#A5B4FC] text-sm tracking-wide">Confirm your new sign-in email</p>
        </div>
        {!token ? (
          <div className="space-y-4">
            <Bad>Part of this link is missing. Open it from the email again, or ask for the change again in Settings → Profile.</Bad>
            <AskAgain />
          </div>
        ) : done ? (
          <div className="space-y-4">
            <Good>Done. Sign in with {done} from now on.</Good>
            <GoTo label="Go to Velocity" />
          </div>
        ) : dead ? (
          <div className="space-y-4">
            <Bad>{dead}</Bad>
            <AskAgain />
          </div>
        ) : (
          <div className="space-y-4">
            {error && <Bad>{error}</Bad>}
            <Button
              className={linkPagePrimary}
              disabled={confirm.isPending}
              onClick={() => { setError(null); confirm.mutate({ token }); }}
            >
              {confirm.isPending
                ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Confirming…</>
                : <><MailCheck className="mr-2 h-4 w-4" /> Use this email to sign in</>}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
