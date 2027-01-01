/**
 * One letter to a lead, or the same to several (moved out of the Leads page
 * 2027-01-01, so a lead's own page can write back to what they asked).
 */
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Loader2, Send, Wand2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { confirmAction } from "@/components/usip/Common";
import { RichTextEditor } from "@/components/usip/RichTextEditor";
import { invalidateLeadReads } from "@/lib/entityCache";
import { dropLetter, lettersToLeads, useKeptLetter } from "@/lib/keptDrafts";
import { trpc } from "@/lib/trpc";
import { isEmptyEmailBody } from "@shared/emailBody";

/** leads.sendAdHocEmailBulk's cap (server/routers/crm.ts LEAD_BULK_SEND_MAX). */
export const LEAD_BULK_SEND_MAX = 50;

export function SendEmailModal({ open, onOpenChange, leadIds, onComplete, to, children }: {
  open: boolean; onOpenChange: (v: boolean) => void; leadIds: number[]; onComplete?: () => void;
  /** Who one letter is to, on that person's own page. */
  to?: string;
  /** Shown above the letter: what they wrote, when it answers that. */
  children?: ReactNode;
}) {
  const utils = trpc.useUtils();
  // Kept under the leads ticked: one letter for the list was still there, ready to go, for the next ones.
  const { subject, setSubject, body, setBody, byAi, setByAi } = useKeptLetter(lettersToLeads(leadIds));
  const [aiPrompt, setAiPrompt] = useState("");
  const [useAi, setUseAi] = useState(false);
  const [sent, setSent] = useState(false);
  // Copy only: "Use AI" fills this form and saves no draft (R50).
  const compose = trpc.emailDrafts.compose.useMutation({
    onSuccess: (d) => { setSubject(d.subject ?? ""); setBody(d.body ?? ""); setByAi(); setUseAi(false); },
    onError: (e: any) => toast.error(e.message),
  });
  // One request for every selected lead, capped on the server, one result
  // per lead (R5). It looped the single send from here, one call a lead.
  const tooMany = leadIds.length > LEAD_BULK_SEND_MAX;
  const send = trpc.leads.sendAdHocEmailBulk.useMutation({
    onSuccess: (r, sent) => {
      const failed = r.results.filter((x) => !x.ok);
      if (r.sent === 0) { toast.error(failed[0]?.error ?? "Nothing was sent"); return; }
      if (failed.length) toast.warning(`Sent to ${r.sent} of ${r.results.length}. ${failed.length} not sent: ${failed[0]?.error ?? "failed"}`);
      dropLetter(lettersToLeads(sent.leadIds));
      setSent(true);
      invalidateLeadReads(utils);
      onComplete?.();
    },
    onError: (e: any) => toast.error(e.message),
  });
  const sending = send.isPending;
  function sendAll() {
    const go = () => send.mutate({ leadIds, subject, body, aiGenerated: byAi });
    // One lead is the composer's own Send; several are a bulk send, said
    // first with the number (audit U5, X1.8).
    if (leadIds.length <= 1) { go(); return; }
    confirmAction({
      title: `Email ${leadIds.length} leads?`,
      description: `"${subject}" goes to each of them separately.`,
      count: { n: leadIds.length, one: "lead" },
      consequence: { kind: "sends", channel: "email", n: leadIds.length },
      confirmLabel: `Send ${leadIds.length}`,
      destructive: false,
    }, go);
  }
  function reset() { setAiPrompt(""); setUseAi(false); setSent(false); }
  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) { reset(); } onOpenChange(v); }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader><DialogTitle className="flex items-center gap-2"><Send className="size-4 text-blue-500" />{to ? `Write to ${to}` : `Send Email to ${leadIds.length} lead${leadIds.length !== 1 ? "s" : ""}`}</DialogTitle></DialogHeader>
        {sent ? (
          <div className="py-8 text-center space-y-3">
            <div className="text-4xl">✅</div>
            <p className="text-sm text-muted-foreground">Email sent successfully.</p>
            <Button variant="outline" onClick={reset}>Send another</Button>
          </div>
        ) : (
          <div className="space-y-3 py-2">
            {children}
            <div className="flex items-center gap-2">
              <Button variant={useAi ? "default" : "outline"} size="sm" onClick={() => setUseAi(!useAi)} className="gap-1.5">
                <Wand2 className="size-3.5" />Use AI
              </Button>
              {useAi && (
                <>
                  <Input aria-label="Describe the email" placeholder="Describe the email…" value={aiPrompt} onChange={(e) => setAiPrompt(e.target.value)} className="flex-1 h-8 text-sm" />
                  <Button size="sm" onClick={() => compose.mutate({ prompt: aiPrompt, toLeadId: leadIds.length === 1 ? leadIds[0] : undefined, previewOnly: true })} disabled={!aiPrompt || compose.isPending}>
                    {compose.isPending ? <Loader2 className="size-3.5 animate-spin" /> : "Generate"}
                  </Button>
                </>
              )}
            </div>
            <div data-kept className="space-y-3">
            <Input aria-label="Subject" placeholder="Subject" value={subject} onChange={(e) => setSubject(e.target.value)} />
            <RichTextEditor placeholder="Body…" value={body} onChange={setBody} minHeight="160px" compact aiContext={{ subject, leadId: leadIds.length === 1 ? leadIds[0] : undefined }} />
            </div>
            {tooMany && (
              <p className="text-xs text-amber-700 dark:text-amber-400">Send to at most {LEAD_BULK_SEND_MAX} leads at a time — {leadIds.length} are selected. For more, add them to a sequence.</p>
            )}
            <div className="flex gap-2 justify-end">
              <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button onClick={sendAll} disabled={!subject || isEmptyEmailBody(body) || sending || tooMany}>
                {sending ? <Loader2 className="size-4 animate-spin mr-1" /> : <Send className="size-4 mr-1" />}
                Send
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
