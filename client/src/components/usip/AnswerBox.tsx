/**
 * The answer to an email reply, written and sent where the reply is read
 * (2027-01-01). It goes from the mailbox they wrote to, through the Mailbox's
 * own send and its checks. A Cc, a file or a template takes the Mailbox's
 * bigger box, which starts from the words written here.
 */
import { useEffect, useState } from "react";
import { Link } from "wouter";
import { AlertCircle, Copy, Send, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { confirmAction, fmtDateTime } from "@/components/usip/Common";
import { useReadOnlyWorkspace } from "@/hooks/useReadOnlyWorkspace";
import { invalidateSentEmailReads } from "@/lib/entityCache";
import { keepDraft, keptDraft, useHasKeptEmail, useWarnBeforeReload } from "@/lib/keptDrafts";
import { trpc } from "@/lib/trpc";
import { ComposeDialog } from "@/pages/usip/Mailbox";
import { blanksLeft } from "@shared/letterFields";
import { composeBodyHtml, emailKey } from "@shared/mailCompose";

/**
 * The words of one answer, kept while they are unfinished. The AI's suggestion
 * stands there first, and nothing of it is the person's own. Not once the reply
 * is handled: it would stand ready to go out a second time.
 */
export function useAnswer(reply: { id: number; suggestedReply?: string | null; handledAt?: Date | string | null } | null) {
  const key = `answer:${reply?.id ?? 0}`;
  const [ai, setAi] = useState(reply && !reply.handledAt ? reply.suggestedReply ?? "" : "");
  const [text, write] = useState(() => (reply ? keptDraft(key) : "") || ai);
  const [replaced, setReplaced] = useState<string | null>(null);
  const own = text.trim() !== "" && text !== ai;
  useWarnBeforeReload(own);
  const setText = (next: string, from: string = ai) => { write(next); keepDraft(key, next === from ? "" : next); };
  return {
    text, own, replaced,
    setText: (next: string) => setText(next),
    /** An AI draft takes the place of what stands there; a person's own words can come back. */
    setDraft: (draft: string) => { setReplaced(own ? text : null); setAi(draft); setText(draft, draft); },
    putBack: () => { if (replaced !== null) setText(replaced); setReplaced(null); },
    clear: () => { setReplaced(null); write(""); keepDraft(key, ""); },
  };
}
export type Answer = ReturnType<typeof useAnswer>;

/** What an answer needs before it can go, with the workspace's own read-only state put first. */
export function useAnswering(replyId: number) {
  const readOnly = useReadOnlyWorkspace();
  const q = trpc.conversations.answering.useQuery({ id: replyId }, { enabled: replyId > 0, staleTime: 0, refetchOnWindowFocus: false });
  const d = q.data;
  const from = d?.mailboxes[0];
  const refused = readOnly ? "This workspace can be read but not changed, so nothing can be sent from it." : d?.refused ?? null;
  const state = d && from
    ? { mode: "reply" as const, accountId: from.id, to: d.to, cc: "", subject: d.subject, threadId: d.threadId, inReplyTo: d.inReplyTo, references: d.references }
    : null;
  return { q, d, from, refused, state };
}
export type Answering = ReturnType<typeof useAnswering>;

export function AnswerBox({ replyId, answer, answering, onBigger, onSent }: { replyId: number; answer: Answer; answering: Answering; onBigger: () => void; onSent: () => void }) {
  const utils = trpc.useUtils();
  const { q, d, from, refused, state } = answering;
  const waits = useHasKeptEmail(state ? emailKey(state) : "");
  const draft = trpc.conversations.draftReply.useMutation({
    onSuccess: (r) => { if (r?.body) answer.setDraft(r.body); else toast.error("The AI had no answer to suggest for this one."); },
    onError: (e) => toast.error(e.message),
  });
  const send = trpc.mailbox.sendReply.useMutation({
    onSuccess: () => { toast.success("Answer sent"); answer.clear(); void invalidateSentEmailReads(utils); onSent(); },
    onError: (e) => toast.error(e.message),
  });

  function go() {
    if (!state || send.isPending) return;
    const text = answer.text.trim();
    const it = () => send.mutate({
      accountId: state.accountId, threadId: state.threadId ?? "", inReplyTo: state.inReplyTo, references: state.references,
      to: state.to, subject: state.subject, bodyHtml: composeBodyHtml(text), bodyText: text,
    });
    const blanks = blanksLeft(text);
    if (!blanks.length) { it(); return; }
    confirmAction({
      title: `Send it with ${blanks.slice(0, 3).join(", ")} in it?`,
      description: "Nothing fills that in on the way: they would read it as it stands.",
      confirmLabel: "Send as it is",
      destructive: false,
    }, it);
  }

  return (
    <div className="space-y-2" data-answer="">
      {d?.answered && (
        <p className="text-xs text-foreground" data-answered="">
          {d.answered.by || "Somebody here"} wrote to them on {fmtDateTime(d.answered.at)}, after this came in{d.answered.from ? <>, from <span className="break-all">{d.answered.from}</span></> : null}.
        </p>
      )}
      {waits ? (
        <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/30 p-3 text-sm">
          <span className="min-w-40 flex-1">You began an answer and haven't sent it.</span>
          <Button size="sm" onClick={onBigger}>Continue answer</Button>
        </div>
      ) : (
        <>
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-medium">Your answer</div>
            <div className="flex items-center gap-1">
              <Button size="sm" variant="ghost" className="h-6 text-[11px] gap-1" disabled={draft.isPending} onClick={() => draft.mutate({ id: replyId })}>
                <Sparkles className="size-3" /> {draft.isPending ? "Drafting…" : "Draft with AI"}
              </Button>
              {answer.text && (
                <Button size="sm" variant="ghost" className="h-6 text-[11px] gap-1" onClick={() => { void navigator.clipboard?.writeText(answer.text).then(() => toast.success("Copied")); }}>
                  <Copy className="size-3" /> Copy
                </Button>
              )}
            </div>
          </div>
          <Textarea aria-label="Your answer" value={answer.text} onChange={(e) => answer.setText(e.target.value)} rows={5} className="text-[13px]" placeholder="Write your answer, or let AI draft one…" />
          {answer.replaced !== null && (
            <p className="text-xs text-muted-foreground">
              The AI draft took the place of what you wrote.{" "}
              <button type="button" className="text-primary underline underline-offset-2" onClick={answer.putBack}>Put mine back</button>
            </p>
          )}
          {refused && (
            <div role="status" className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
              <AlertCircle className="mt-0.5 size-3.5 shrink-0" /><span className="min-w-0 [overflow-wrap:anywhere]">{refused}</span>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {from && (
              <>
                <Button size="sm" variant={answer.own ? "default" : "outline"} disabled={!answer.text.trim() || !!refused || send.isPending} onClick={go}>
                  <Send className="size-3.5" /> {send.isPending ? "Sending…" : "Send"}
                </Button>
                <Button size="sm" variant="ghost" disabled={!!refused || send.isPending} onClick={onBigger}>Add a Cc, a file or a template</Button>
              </>
            )}
            <p className="w-full text-xs text-muted-foreground [overflow-wrap:anywhere]" data-answer-from="">
              {q.isLoading ? "Looking up the mailbox they wrote to…"
                : q.isError ? <>Velocity couldn't look up which mailbox to answer from. <button type="button" className="text-primary underline underline-offset-2" onClick={() => void q.refetch()}>Try again</button></>
                  : !from ? <>{d?.instead} There is no mailbox of yours or the workspace's to answer from. <Link href="/v2/settings/connected-accounts" className="text-primary underline underline-offset-2">Connect one</Link></>
                    : d?.instead ? <>{d.instead} Your answer goes from {from.email}.</>
                      : <>Goes from {from.email}, the mailbox they wrote to.</>}
            </p>
          </div>
        </>
      )}
    </div>
  );
}

/** The Mailbox's own email box, with the answer so far in it. */
export function BiggerAnswer({ answer, answering, onClose, onSent }: { answer: Answer; answering: Answering; onClose: () => void; onSent: () => void }) {
  const { d, state, refused } = answering;
  const key = state ? emailKey(state) : "";
  const kept = useHasKeptEmail(key);
  // Once the bigger box keeps the email, the words here are an older copy of it.
  useEffect(() => { if (kept) answer.clear(); }, [kept]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!d || !state) return null;
  return (
    <ComposeDialog
      state={{ ...state, body: answer.text }}
      before={{ mailboxes: d.mailboxes, last: null, refused }}
      onClose={onClose}
      onSent={() => { answer.clear(); onSent(); }}
    />
  );
}
