/**
 * An AI-drafted reply for a person to read, change and send (step 3: Waiting
 * on you, Introductions). Send goes through mailbox.sendReply, so the
 * mailbox's own pause, suppression, ownership and daily-cap checks apply.
 * Nothing is sent until the person presses Send.
 */
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { trpc } from "@/lib/trpc";
import { useUnsavedChangesGuard } from "@/lib/leaveGuard";
import { escapeHtml } from "@shared/escapeHtml";
import { Copy, Send, X } from "lucide-react";
import { toast } from "sonner";

export type ReplyDraft = {
  to: string; cc: string; subject: string; body: string;
  accountId: number | null; inReplyTo: string | null; threadId: string | null; times: string[];
};

/** Plain text as paragraphs: every character escaped, blank lines split paragraphs. */
export function replyBodyHtml(text: string): string {
  return text.trim().split(/\n{2,}/).map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br>")}</p>`).join("");
}

export function ReplyComposer({ draft, onSent, onCancel }: { draft: ReplyDraft; onSent: () => void; onCancel: () => void }) {
  const [to, setTo] = useState(draft.to);
  const [cc, setCc] = useState(draft.cc);
  const [subject, setSubject] = useState(draft.subject);
  const [body, setBody] = useState(draft.body);
  useUnsavedChangesGuard(body !== draft.body, "The reply you changed hasn't been sent. Leave without sending it?");
  const send = trpc.mailbox.sendReply.useMutation({
    onSuccess: () => { toast.success("Reply sent"); onSent(); },
    onError: (e) => toast.error(e.message),
  });
  const confirmsLeft = (body.match(/\[CONFIRM:[^\]]*\]/gi) ?? []).length;
  function go() {
    if (!draft.accountId) return;
    send.mutate({
      accountId: draft.accountId,
      threadId: draft.threadId ?? "",
      inReplyTo: draft.inReplyTo ?? undefined,
      references: draft.inReplyTo ?? undefined,
      to: to.trim(),
      cc: cc.trim() || undefined,
      subject: subject.trim(),
      bodyHtml: replyBodyHtml(body),
      bodyText: body.trim(),
    });
  }
  return (
    <div className="rounded-xl border bg-card p-3 space-y-2" data-reply-composer="">
      <div className="grid gap-2 sm:grid-cols-2">
        <Input aria-label="To" value={to} onChange={(e) => setTo(e.target.value)} className="h-8 text-xs" />
        <Input aria-label="Cc" placeholder="Cc" value={cc} onChange={(e) => setCc(e.target.value)} className="h-8 text-xs" />
      </div>
      <Input aria-label="Subject" value={subject} onChange={(e) => setSubject(e.target.value)} className="h-8 text-xs" />
      <Textarea aria-label="Reply" rows={9} value={body} onChange={(e) => setBody(e.target.value)} className="text-sm" />
      {draft.times.length > 0 && <p className="text-[11px] text-muted-foreground">Times offered are your open times: {draft.times.join(" · ")}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {draft.accountId ? (
          <Button size="sm" onClick={go} disabled={send.isPending || !to.trim() || !subject.trim() || !body.trim() || confirmsLeft > 0}
            title={confirmsLeft ? "Fill in each [CONFIRM: …] first" : undefined}>
            <Send className="size-3.5" /> {send.isPending ? "Sending…" : "Send"}
          </Button>
        ) : (
          <span className="text-xs text-muted-foreground">No mailbox of yours received this. Copy the text and send it from your email.</span>
        )}
        <Button size="sm" variant="outline" onClick={() => { void navigator.clipboard?.writeText(body); toast.success("Copied"); }}>
          <Copy className="size-3.5" /> Copy
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}><X className="size-3.5" /> Discard</Button>
        {confirmsLeft > 0 && <span className="text-xs text-amber-700 dark:text-amber-300">{confirmsLeft} [CONFIRM] to fill in before it can go</span>}
      </div>
    </div>
  );
}
