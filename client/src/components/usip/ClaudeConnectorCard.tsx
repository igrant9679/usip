/**
 * The Claude connector (MissionForge review section 5, step 6). On claude.ai
 * you add the address as a custom connector and sign in (OAuth); apps
 * connected that way are listed here to disconnect. For Claude Code and other
 * clients that send a header, make a token here instead.
 * The token is shown once; only its last four characters are kept to name
 * it. Read-only: Claude can look, never change or send anything.
 */
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ConfirmButton } from "@/components/usip/Common";
import { trpc } from "@/lib/trpc";
import { Copy, KeyRound } from "lucide-react";
import { toast } from "sonner";

export function ClaudeConnectorCard() {
  const utils = trpc.useUtils();
  const list = trpc.mcpTokens.list.useQuery();
  const [name, setName] = useState("Claude");
  const [made, setMade] = useState<{ token: string; url: string } | null>(null);
  const create = trpc.mcpTokens.create.useMutation({
    onSuccess: (d) => { setMade({ token: d.token, url: d.url }); utils.mcpTokens.list.invalidate(); },
    onError: (e) => toast.error(e.message),
  });
  const revoke = trpc.mcpTokens.revoke.useMutation({
    onSuccess: () => { toast.success("Revoked. It stops working now."); utils.mcpTokens.list.invalidate(); },
    onError: (e) => toast.error(e.message),
  });
  const apps = trpc.mcpTokens.connectedApps.useQuery();
  const disconnect = trpc.mcpTokens.disconnectApp.useMutation({
    onSuccess: () => { toast.success("Disconnected. It stops working now."); utils.mcpTokens.connectedApps.invalidate(); },
    onError: (e) => toast.error(e.message),
  });
  const copy = (v: string) => navigator.clipboard.writeText(v).then(() => toast.success("Copied"), () => toast.error("Couldn't copy; select it instead"));
  const rows = list.data?.tokens ?? [];
  return (
    <div className="rounded-xl border bg-card p-4 space-y-3" data-claude-connector="">
      <div>
        <p className="flex items-center gap-1.5 text-sm font-semibold text-foreground"><KeyRound className="size-4" /> Claude connector</p>
        <p className="text-xs text-muted-foreground">Ask Claude about this week, your deals, people, tasks and approvals. It sees what you see in this workspace and can't change or send anything. On claude.ai, add the address below as a custom connector and sign in. For Claude Code, make a token.</p>
      </div>
      {list.data?.url && (
        <div className="flex items-center gap-2">
          <code className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1 text-xs">{list.data.url}</code>
          <Button size="sm" variant="ghost" className="gap-1" onClick={() => copy(list.data!.url)}><Copy className="size-3.5" /> Copy</Button>
        </div>
      )}
      {(apps.data ?? []).length > 0 && (
        <div className="space-y-1" data-connected-apps="">
          <p className="text-xs font-medium text-foreground">Connected by signing in</p>
          <ul className="divide-y text-xs">
            {(apps.data ?? []).map((a) => (
              <li key={a.id} className="flex items-center gap-2 py-1.5">
                <span className="font-medium text-foreground">{a.name}</span>
                <span className="text-muted-foreground">· since {new Date(a.createdAt).toLocaleDateString()}</span>
                <span className="text-muted-foreground">· {a.lastUsedAt ? `last used ${new Date(a.lastUsedAt).toLocaleDateString()}` : "not used yet"}</span>
                <ConfirmButton ariaLabel={`Disconnect ${a.name}`} variant="ghost" size="sm" className="ml-auto h-7 text-red-500 hover:text-red-800 dark:hover:text-red-300"
                  title={`Disconnect "${a.name}"?`} description="It loses access straight away. Your data is not touched." confirmLabel="Disconnect"
                  onConfirm={() => disconnect.mutate({ id: a.id })}>Disconnect</ConfirmButton>
              </li>
            ))}
          </ul>
        </div>
      )}
      {made && (
        <div className="rounded-xl border bg-card p-3 space-y-2">
          <p className="text-xs font-medium text-foreground">Your new token. Copy it now: it won't be shown again.</p>
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 break-all rounded bg-muted px-2 py-1 text-xs" data-new-token="">{made.token}</code>
            <Button size="sm" variant="outline" className="gap-1" onClick={() => copy(made.token)}><Copy className="size-3.5" /> Copy</Button>
          </div>
          <p className="text-[11px] text-muted-foreground">In Claude Code:</p>
          <code className="block break-all rounded bg-muted px-2 py-1 text-[11px]" data-claude-code-command="">{`claude mcp add --transport http velocity ${made.url} --header "Authorization: Bearer ${made.token}"`}</code>
          <Button size="sm" variant="ghost" onClick={() => setMade(null)}>Done</Button>
        </div>
      )}
      {rows.length > 0 && (
        <ul className="divide-y text-xs">
          {rows.map((t) => (
            <li key={t.id} className="flex items-center gap-2 py-1.5">
              <span className="font-medium text-foreground">{t.name}</span>
              <span className="text-muted-foreground">ends …{t.tokenHint}</span>
              <span className="text-muted-foreground">· made {new Date(t.createdAt).toLocaleDateString()}</span>
              <span className="text-muted-foreground">· {t.lastUsedAt ? `last used ${new Date(t.lastUsedAt).toLocaleDateString()}` : "not used yet"}</span>
              <ConfirmButton ariaLabel={`Revoke ${t.name}`} variant="ghost" size="sm" className="ml-auto h-7 text-red-500 hover:text-red-800 dark:hover:text-red-300"
                title={`Revoke "${t.name}"?`} description="Claude loses access with this token straight away. Your data is not touched." confirmLabel="Revoke"
                onConfirm={() => revoke.mutate({ id: t.id })}>Revoke</ConfirmButton>
            </li>
          ))}
        </ul>
      )}
      <div className="flex items-center gap-2">
        <Input aria-label="Token name" value={name} maxLength={80} className="h-8 max-w-[14rem] text-xs" onChange={(e) => setName(e.target.value)} />
        <Button size="sm" variant="outline" disabled={create.isPending || !name.trim()} onClick={() => create.mutate({ name })}>
          {create.isPending ? "Making…" : "Make a token"}
        </Button>
      </div>
    </div>
  );
}
