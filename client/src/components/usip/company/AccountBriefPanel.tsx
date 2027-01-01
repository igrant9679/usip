/**
 * AI Account Brief — a streamed, saved 300-word summary of one company.
 *
 * Moved out of RecordDrawer so the company profile can host it (audit
 * 2026-10-20, R47): the drawer's account view went with the retired v1
 * company pages, which left the brief reachable from nowhere.
 */
import { useRef, useState } from "react";
import { toast } from "sonner";
import { Brain, Download, FileText, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { trpc } from "@/lib/trpc";
import { readAiStream } from "@/lib/aiStream";
import { ChatMarkdown } from "@/components/usip/ChatMarkdown";
import { confirmAction } from "@/components/usip/Common";
import { useSourceBudgets } from "@/components/usip/SpendPreview";
import { aiCallText } from "@shared/spendPreview";

/**
 * What one brief costs, said before it is generated (audit 2026-10-20, F35;
 * F8's rule that every control that spends says so first): one streamed model
 * call over the company's record and up to five contacts, deals and recent
 * activities, writing about 300 words. The prompt is about 700 tokens and the
 * brief about 600, so roughly 1,300; the month's AI use is shown beside it.
 */
export const ACCOUNT_BRIEF_TOKEN_ESTIMATE = 1300;

export function accountBriefCostText(ai?: { used: number; cap: number | null } | null): string {
  return `${aiCallText(1, ai, "to write a 300-word brief from this company's record and up to 5 contacts, 5 deals and 5 recent activities")} A brief uses about ${ACCOUNT_BRIEF_TOKEN_ESTIMATE.toLocaleString("en-US")} tokens.`;
}

export function AccountBriefPanel({ accountId }: { accountId: number }) {
  const utils = trpc.useUtils();
  const budgets = useSourceBudgets();
  const { data: brief, isLoading } = trpc.accountBriefs.getLatest.useQuery({ accountId });
  const exportPdf = trpc.accountBriefs.exportPdf.useMutation({
    onSuccess: (data) => {
      window.open(data.url, "_blank");
      toast.success("PDF ready");
    },
    onError: (e) => toast.error(e.message),
  });

  // Streaming generation — replaces the trpc.accountBriefs.generate mutation.
  // Tokens fill `streamingContent` live; on completion the route saves to DB
  // and we invalidate the getLatest query so the saved row replaces the buffer.
  const [streaming, setStreaming] = useState(false);
  const [streamingContent, setStreamingContent] = useState("");
  const [unsaved, setUnsaved] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const handleGenerate = async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setStreamingContent("");
    setUnsaved(false);
    setStreaming(true);
    try {
      await readAiStream(`/api/accounts/${accountId}/brief/stream`, {
        signal: controller.signal,
        onText: setStreamingContent,
        // The server keeps the whole brief; the saved row then takes this text's place.
        onEvent: (e) => { if (e.type === "saved") { utils.accountBriefs.getLatest.invalidate({ accountId }); toast.success("Account brief saved"); } },
      });
    } catch (err) {
      setUnsaved(true);
      if (!controller.signal.aborted) toast.error(err instanceof Error ? err.message : "Generation failed");
    } finally {
      if (abortRef.current === controller) { abortRef.current = null; setStreaming(false); }
    }
  };

  // Generating spends AI tokens: say how many and ask first (F35).
  const askGenerate = (regenerate: boolean) => confirmAction({
    title: regenerate ? "Regenerate this account brief?" : "Generate an account brief?",
    description: `${accountBriefCostText(budgets.data?.ai)}${regenerate ? " The new brief replaces the one shown." : ""}`,
    confirmLabel: regenerate ? "Regenerate brief" : "Generate brief", destructive: false,
  }, () => { void handleGenerate(); });

  const handleStop = () => {
    abortRef.current?.abort();
    setStreaming(false);
  };

  if (isLoading) {
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground py-6">
        <Loader2 className="size-3 animate-spin" /> Loading…
      </div>
    );
  }

  // Show streaming buffer while in flight; show saved brief when idle.
  const showStreaming = streaming || (streamingContent && !brief);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <div>
          <p className="text-sm font-semibold">AI Account Brief</p>
          {brief && !streaming && (
            <p className="text-xs text-muted-foreground">
              Generated {new Date(brief.generatedAt).toLocaleDateString()}
            </p>
          )}
          {streaming && (
            <p className="text-xs text-muted-foreground">Generating…</p>
          )}
        </div>
        <div className="flex gap-2">
          {streaming && (
            <Button size="sm" variant="ghost" onClick={handleStop}>
              Stop
            </Button>
          )}
          {brief && !streaming && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => exportPdf.mutate({ briefId: brief.id })}
              disabled={exportPdf.isPending}
            >
              {exportPdf.isPending ? <Loader2 className="size-3 animate-spin mr-1" /> : <Download className="size-3 mr-1" />}
              PDF
            </Button>
          )}
          <Button size="sm" onClick={() => askGenerate(!!brief)} disabled={streaming}>
            {streaming ? <Loader2 className="size-3 animate-spin mr-1" /> : <Brain className="size-3 mr-1" />}
            {brief ? "Regenerate" : "Generate Brief"}
          </Button>
        </div>
      </div>

      {!brief && !streaming && !streamingContent && (
        <div className="rounded-lg border bg-muted/30 p-6 text-center">
          <FileText className="size-8 text-muted-foreground/30 mx-auto mb-2" />
          <p className="text-sm text-muted-foreground">No brief generated yet.</p>
          <p className="text-xs text-muted-foreground mt-1">
            Click "Generate Brief" to create an AI-powered 300-word executive account summary. You'll see what it costs before it runs.
          </p>
        </div>
      )}

      {showStreaming && (
        <div className="rounded-xl border bg-card p-4">
          <div className="text-sm">
            {streamingContent ? <ChatMarkdown text={streamingContent} /> : (
              <span className="text-muted-foreground italic">Connecting…</span>
            )}
          </div>
          {unsaved && !streaming && (
            <p className="mt-3 border-t pt-3 text-xs text-muted-foreground" data-brief-unsaved="">This stopped before it was saved, so it may not be the whole brief. Press Generate Brief for one that is kept.</p>
          )}
        </div>
      )}

      {brief && !showStreaming && (
        <div className="rounded-xl border bg-card p-4">
          <div className="text-sm">
            <ChatMarkdown text={brief.content} />
          </div>
        </div>
      )}
    </div>
  );
}
