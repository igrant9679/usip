/**
 * The consent screen for the Claude connector's OAuth sign-in. An app such as
 * claude.ai sends the person here; once signed in they choose the workspace
 * and say yes or no. Yes sends the browser back to the app's registered
 * return address with a one-time code. The app then reads Velocity as this
 * person in this workspace, and only reads.
 *
 * Nothing redirects until the server has matched the app and its exact return
 * address; a request it can't match shows an error here instead.
 */
import { useMemo, useState } from "react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { QueryError } from "@/components/usip/Shell";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { usePageTitle } from "@/lib/usePageTitle";
import { KeyRound } from "lucide-react";
import { toast } from "sonner";

const KEYS = ["response_type", "client_id", "redirect_uri", "code_challenge", "code_challenge_method", "state", "scope", "resource"] as const;

export function authorizeParamsFrom(search: string) {
  const q = new URLSearchParams(search);
  const out: Partial<Record<(typeof KEYS)[number], string>> = {};
  for (const k of KEYS) { const v = q.get(k); if (v != null) out[k] = v; }
  return out;
}

export default function OAuthAuthorize() {
  usePageTitle("Connect an app");
  const params = useMemo(() => authorizeParamsFrom(window.location.search), []);
  const { workspaces, current, switchTo } = useWorkspace();
  const describe = trpc.mcpTokens.describeAuthorization.useQuery(params, { retry: false });
  const [leaving, setLeaving] = useState(false);
  const go = (d: { redirect: string }) => { setLeaving(true); window.location.assign(d.redirect); };
  const approve = trpc.mcpTokens.approveAuthorization.useMutation({ onSuccess: go, onError: (e) => toast.error(e.message) });
  const deny = trpc.mcpTokens.denyAuthorization.useMutation({ onSuccess: go, onError: (e) => toast.error(e.message) });
  const usable = workspaces.filter((w) => !w.archivedAt);
  const busy = approve.isPending || deny.isPending || leaving;

  return (
    <div className="min-h-screen flex items-center justify-center bg-background p-4">
      <div className="w-full max-w-md rounded-xl border bg-card p-6 space-y-4" data-oauth-consent="">
        <p className="flex items-center gap-2 text-base font-semibold text-foreground"><KeyRound className="size-5" /> Connect an app to Velocity</p>
        {describe.isLoading ? (
          <Skeleton className="h-24 w-full" />
        ) : describe.isError ? (
          <QueryError what="this sign-in request" message={describe.error.message} compact />
        ) : describe.data ? (
          <>
            <p className="text-sm text-foreground"><span className="font-semibold">{describe.data.clientName}</span> wants to read Velocity as you.</p>
            <ul className="list-disc pl-5 text-xs text-muted-foreground space-y-1">
              <li>It can see this week, people, companies, leads, deals, tasks and emails waiting for approval: what you can see in the workspace below.</li>
              <li>It can't change, send or approve anything, and it spends no credits.</li>
              <li>You can disconnect it at any time in Settings, Profile, Security.</li>
            </ul>
            {usable.length > 1 ? (
              <label className="block text-xs text-muted-foreground">Workspace
                <select aria-label="Workspace" className="mt-1 block w-full rounded-md border bg-background px-2 py-1.5 text-sm text-foreground"
                  value={current?.id ?? ""} disabled={busy} onChange={(e) => switchTo(Number(e.target.value))}>
                  {usable.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
                </select>
              </label>
            ) : (
              <p className="text-xs text-muted-foreground">Workspace: <span className="text-foreground">{current?.name}</span></p>
            )}
            <p className="text-xs text-muted-foreground">You'll go back to <span className="font-medium text-foreground">{describe.data.redirectHost}</span>.</p>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" disabled={busy} onClick={() => deny.mutate(params)}>Cancel</Button>
              <Button disabled={busy || !current} onClick={() => approve.mutate(params)} data-oauth-allow="">{approve.isPending || leaving ? "Connecting…" : "Allow read-only access"}</Button>
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}
