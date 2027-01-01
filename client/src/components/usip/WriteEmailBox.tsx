/**
 * The box WriteEmail.tsx opens: the Mailbox's own email box, once it is known
 * which mailboxes it can leave from and whether anything would stop it.
 */
import { useEffect, useState } from "react";
import { Link } from "wouter";
import { AlertCircle, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { WriteToPerson } from "@/components/usip/WriteEmail";
import { useReadOnlyWorkspace } from "@/hooks/useReadOnlyWorkspace";
import { trpc } from "@/lib/trpc";
import { ComposeDialog } from "@/pages/usip/Mailbox";

/** A wait shorter than this shows nothing, so the email box doesn't open behind another that closes. */
const A_MOMENT = 400;

export default function WriteEmailBox({ person, onClose }: { person: WriteToPerson; onClose: () => void }) {
  const readOnly = useReadOnlyWorkspace();
  const q = trpc.mailbox.beforeWriting.useQuery({ email: person.email }, { staleTime: 0, refetchOnWindowFocus: false });
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), A_MOMENT);
    return () => clearTimeout(t);
  }, []);

  const from = q.data?.mailboxes[0];
  if (q.data && from) {
    return (
      <ComposeDialog
        state={{ mode: "new", person, accountId: from.id, to: person.email, subject: "", body: "", cc: "" }}
        before={readOnly ? { ...q.data, refused: "This workspace can be read but not changed, so nothing can be sent from it." } : q.data}
        onClose={onClose}
      />
    );
  }
  const loading = !q.data && !q.isError;
  if (loading && !slow) return null;
  const inMailProgram = <Button variant="outline" asChild><a href={`mailto:${person.email}`} onClick={onClose}>Use my mail program</a></Button>;
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-[calc(100%-2rem)] sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="truncate pr-8">Write to {person.name || person.email}</DialogTitle>
          <DialogDescription className={loading ? "sr-only" : undefined}>
            {loading ? "Opening the email." : q.isError
              ? "Velocity couldn't look up your mailboxes just now."
              : "There is no mailbox to write from yet. Connect yours, and an email you write here goes out from it and stays on their page."}
          </DialogDescription>
        </DialogHeader>
        {loading ? (
          <p role="status" className="flex items-center gap-2 py-4 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Opening…</p>
        ) : (
          <>
            {q.isError && <p className="flex items-start gap-2 text-xs text-muted-foreground"><AlertCircle className="mt-0.5 size-3.5 shrink-0" /><span className="min-w-0 break-words">{q.error.message}</span></p>}
            <DialogFooter>
              {inMailProgram}
              {q.isError
                ? <Button onClick={() => void q.refetch()} disabled={q.isFetching}>Try again</Button>
                : <Button asChild><Link href="/v2/settings/connected-accounts" onClick={onClose}>Connect a mailbox</Link></Button>}
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
