/**
 * Full-screen panel for the workspace IP allowlist (2026-12-09).
 *
 * Like MfaRequiredGate, and for the same reason: every page a refused member
 * could be sent to is behind the same gate, so a redirect would land them on
 * a screen of failed queries. It listens for the event main.tsx raises on the
 * refusal and names the address the server saw, which is what an admin needs
 * to add. The ways out are the ones that can work: another network, or sign
 * out (a super admin is never refused, so one can always fix the list).
 */
import { useEffect, useState } from "react";
import { useAuth } from "@/_core/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { ShieldAlert } from "lucide-react";
import { ipFromNotAllowedMessage } from "@shared/ipAllowlist";
import { IP_NOT_ALLOWED_EVENT } from "@/lib/authRedirect";

export function IpNotAllowedGate() {
  const [ip, setIp] = useState<string | null>(null);
  const { logout } = useAuth();

  useEffect(() => {
    const onBlocked = (e: Event) => {
      const message = String((e as CustomEvent).detail ?? "");
      setIp(ipFromNotAllowedMessage(message) ?? "");
    };
    window.addEventListener(IP_NOT_ALLOWED_EVENT, onBlocked);
    return () => window.removeEventListener(IP_NOT_ALLOWED_EVENT, onBlocked);
  }, []);

  if (ip === null) return null;

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-background/95 backdrop-blur-sm p-6" data-ip-not-allowed="">
      <div className="w-full max-w-md rounded-xl border border-border bg-card p-6 shadow-lg space-y-4">
        <div className="flex items-start gap-3">
          <ShieldAlert className="size-5 shrink-0 text-amber-500 mt-0.5" />
          <div className="space-y-1">
            <h2 className="text-base font-semibold">This network isn't approved for this workspace</h2>
            <p className="text-sm text-muted-foreground">
              Your administrator only allows access from approved network addresses
              {ip ? <> and you are connecting from <code className="font-mono text-foreground">{ip}</code></> : null}.
              Switch to an approved network (your office, or the company VPN) and try again, or ask an
              admin to add this address in Settings → Security.
            </p>
          </div>
        </div>
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="outline" size="sm" onClick={() => logout()}>Sign out</Button>
          <Button size="sm" onClick={() => window.location.reload()}>Try again</Button>
        </div>
      </div>
    </div>
  );
}
