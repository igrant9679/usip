/**
 * AIAssistant — Elsie's full page (/v2/ai-assistant; the address is kept).
 *
 * The full-page home of the conversational operator. The chat itself is
 * components/usip/AssistantChat (shared with the Shell drawer, Ctrl+J), and
 * the conversation lives in lib/assistantStore so it follows the user
 * between the drawer and this page.
 *
 * It looks things up through the app's own procedures, recommends, asks
 * when it needs a decision, hands out in-app links, and PROPOSES actions —
 * every action renders as a confirmation card and runs only when the user
 * presses Confirm (assistant.confirmAction). It can send only what the
 * approval queues already hold (approved drafts, proposed meetings), and
 * those cards say so.
 */
import { Shell, useAccentColor } from "@/components/usip/Shell";
import { ListPageHeader } from "@/components/usip/ListKit";
import { pageKeyForRoute } from "@/components/usip/Elsie";
import { lastPageBeforeAssistant, pathOf } from "@/lib/lastPage";
import { ELSIE_NAME } from "@/components/usip/Elsie";
import { AssistantChat } from "@/components/usip/AssistantChat";
import { assistantStore, useAssistantStore } from "@/lib/assistantStore";
import { Button } from "@/components/ui/button";
import { Compass, RotateCcw } from "lucide-react";

export default function AIAssistant() {
  const accent = useAccentColor();
  const { messages } = useAssistantStore();
  // Where the user came from — the page "here"/"this page" refers to.
  const cameFrom = lastPageBeforeAssistant() ?? "";
  const pageKey = pageKeyForRoute(pathOf(cameFrom)) ?? undefined;

  return (
    <Shell title={ELSIE_NAME}>
      <div data-tour-id="ai-assistant-panel" className="flex flex-col h-full min-h-0">
        <ListPageHeader icon={Compass} title={ELSIE_NAME} accent={accent} purpose="Your guide and assistant: looks things up, shows you around, recommends, and runs actions only when you confirm · Ctrl+J anywhere">
          {messages.length > 0 && (
            <Button variant="ghost" size="sm" className="h-7 gap-1.5" onClick={() => assistantStore.reset()}><RotateCcw className="size-3.5" /> New chat</Button>
          )}
        </ListPageHeader>
        <div className="flex-1 min-h-0">
          <AssistantChat pageKey={pageKey} pagePath={cameFrom || undefined} />
        </div>
      </div>
    </Shell>
  );
}
