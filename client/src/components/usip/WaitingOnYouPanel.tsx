/**
 * Inbox → Waiting on you (step 3, E2): emails from people and companies you
 * know whose last word is theirs, from the last 14 days. Draft reply writes
 * one from the email, the deal's stage, recent activity and your open
 * times; you read it, change it and press Send. Done clears it.
 */
import { useState } from "react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { trpc } from "@/lib/trpc";
import { cn } from "@/lib/utils";
import { ReplyComposer, type ReplyDraft } from "@/components/usip/ReplyComposer";
import { GoingQuietPanel } from "@/components/usip/GoingQuietPanel";
import { Check, Sparkles } from "lucide-react";
import { toast } from "sonner";

function ago(d: string | Date): string {
  const h = Math.round((Date.now() - new Date(d).getTime()) / 3_600_000);
  if (h < 1) return "just now";
  if (h < 24) return `${h}h ago`;
  const days = Math.round(h / 24);
  return `${days} ${days === 1 ? "day" : "days"} ago`;
}

export function WaitingOnYouPanel() {
  const [all, setAll] = useState(false);
  const utils = trpc.useUtils();
  const list = trpc.conversations.waitingOnYou.useQuery({ all });
  const [drafts, setDrafts] = useState<Record<number, ReplyDraft>>({});
  const [busy, setBusy] = useState<number | null>(null);
  const draft = trpc.conversations.draftWaitingReply.useMutation({
    onSuccess: (d, v) => setDrafts((m) => ({ ...m, [v.id]: d as ReplyDraft })),
    onError: (e) => toast.error(e.message),
    onSettled: () => setBusy(null),
  });
  const done = trpc.conversations.markHandled.useMutation({
    onSuccess: () => { void utils.conversations.waitingOnYou.invalidate(); void utils.conversations.stats.invalidate(); },
    onError: (e) => toast.error(e.message),
  });
  const rows = list.data ?? [];
  return (
    <div className="flex-1 min-h-0 overflow-auto px-4 md:px-6 py-3 space-y-3" data-waiting-on-you="">
      <div className="flex flex-wrap items-center gap-2">
        <div role="radiogroup" aria-label="Whose mail" className="inline-flex rounded-md border bg-card p-0.5">
          {([false, true] as const).map((v) => (
            <button key={String(v)} type="button" role="radio" aria-checked={all === v} onClick={() => setAll(v)}
              className={cn("h-6 px-2.5 rounded text-xs font-medium", all === v ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}>
              {v ? "Everyone's" : "Mine"}
            </button>
          ))}
        </div>
        <span className="text-[11px] text-muted-foreground">Emails from people and companies you know, where they wrote last. The last 14 days.</span>
      </div>
      {list.isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : rows.length === 0 ? (
        <div className="rounded-xl border bg-card p-6 text-center">
          <p className="text-sm font-medium text-foreground">Nothing waiting on you</p>
          <p className="text-xs text-muted-foreground mt-1">When someone you know emails and it needs an answer, it shows here until you reply or mark it done.</p>
        </div>
      ) : (
        <ul className="space-y-2">
          {rows.map((r) => (
            <li key={r.id} className="rounded-xl border bg-card p-3 space-y-2">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-foreground truncate">
                    {r.contactId ? <Link href={`/contacts/${r.contactId}`} className="hover:underline">{r.contactName || r.fromName || r.fromEmail}</Link> : (r.fromName || r.fromEmail)}
                    {r.accountName && <span className="font-normal text-muted-foreground"> · {r.accountId ? <Link href={`/accounts/${r.accountId}`} className="hover:underline">{r.accountName}</Link> : r.accountName}</span>}
                  </p>
                  <p className="text-xs text-foreground truncate">{r.subject || "(no subject)"}</p>
                  <p className="text-xs text-muted-foreground line-clamp-2">{r.preview}</p>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1 text-[11px] text-muted-foreground">
                  <span>{ago(r.receivedAt)}</span>
                  {r.deal && <Link href={`/opportunities/${r.deal.id}`} className="rounded bg-muted px-1.5 py-0.5 text-foreground hover:underline">{r.deal.name} · {r.deal.stage}</Link>}
                </div>
              </div>
              {drafts[r.id] ? (
                <ReplyComposer draft={drafts[r.id]}
                  onCancel={() => setDrafts((m) => { const n = { ...m }; delete n[r.id]; return n; })}
                  onSent={() => { setDrafts((m) => { const n = { ...m }; delete n[r.id]; return n; }); done.mutate({ id: r.id }); }} />
              ) : (
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" disabled={busy === r.id} onClick={() => { setBusy(r.id); draft.mutate({ id: r.id }); }}>
                    <Sparkles className="size-3.5" /> {busy === r.id ? "Drafting…" : "Draft reply"}
                  </Button>
                  <Button size="sm" variant="ghost" disabled={done.isPending} onClick={() => done.mutate({ id: r.id })}>
                    <Check className="size-3.5" /> Done
                  </Button>
                  <Link href={`/v2/inbox?tab=mailbox&reply=${r.id}`} className="inline-flex items-center text-xs text-muted-foreground hover:text-foreground">Open the thread</Link>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <GoingQuietPanel />
    </div>
  );
}
