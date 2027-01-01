/**
 * HelpDrawer — slide-over help panel
 *
 * Three tabs:
 *  1. Search — full-text article search with instant results
 *  2. Ask AI — conversational AI helper with cited articles
 *  3. Guided Tours — list of available tours for current page + all tours
 *
 * Context-aware: uses `pageKey` from current route to filter articles and tours.
 */

import React, { useCallback, useEffect, useRef, useState } from "react";
import { pageKeyForRoute } from "@/components/usip/Elsie";
import { useLocation } from "wouter";
import { trpc } from "../../lib/trpc";
import { useTourEngine, type Tour } from "./TourEngine";
import { toast } from "sonner";
import { ChatMarkdown } from "@/components/usip/ChatMarkdown";
import { CitedArticles, type CitedArticle } from "@/components/usip/CitedArticles";
import { tablistProps, tabProps } from "@/lib/tabs";
import { openWhatsNew } from "@/components/usip/WhatsNew";
import { useWorkspaceRole } from "@/hooks/useWorkspaceRole";

/* ─── helpers ────────────────────────────────────────────────────────────── */

/**
 * Route → the pageKey articles and tours are filed under. Uses the same
 * longest-prefix table Elsie uses, so /v2/ai-assistant → "ai-assistant" and
 * /v2/sequences → "sequences" — the first-segment rule it replaced mapped every
 * /v2 route to "v2", a key no article has, so "for this page" was empty on all
 * of them (found 2026-08-19). Falls back to the first segment for routes the
 * table does not know.
 */
function routeToPageKey(path: string): string {
  const mapped = pageKeyForRoute(path);
  if (mapped) return mapped;
  const seg = path.split("/").filter(Boolean);
  return seg[0] ?? "dashboard";
}

function timeSince(dateStr: string | Date) {
  const d = typeof dateStr === "string" ? new Date(dateStr) : dateStr;
  const diff = Date.now() - d.getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

/* ─── Sub-components ─────────────────────────────────────────────────────── */

function SearchTab({ pageKey }: { pageKey: string }) {
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setDebouncedQuery(query), 300);
    return () => clearTimeout(timerRef.current);
  }, [query]);

  const { data: results, isFetching } = trpc.helpCenter.searchArticles.useQuery(
    { query: debouncedQuery, limit: 8 },
    { enabled: debouncedQuery.length >= 2 },
  );

  const { data: pageArticles } = trpc.helpCenter.listArticles.useQuery(
    { pageKey, status: "published", limit: 6 },
    { enabled: debouncedQuery.length < 2 },
  );

  // Search telemetry. Nothing the reader did depends on it landing, and a toast
  // over the help drawer would interrupt the thing they opened it to read.
  const logClick = trpc.helpCenter.logSearchClick.useMutation({ meta: { silentError: true } });

  const displayItems = debouncedQuery.length >= 2 ? results : pageArticles;

  return (
    <div className="flex flex-col gap-3">
      <div className="relative">
        <input aria-label="Search help articles"
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search help articles…"
          className="w-full rounded-lg border border-border bg-muted px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-violet-400 pr-8"
          autoFocus
        />
        {isFetching && (
          <div className="absolute right-2.5 top-2.5 h-4 w-4 animate-spin rounded-full border-2 border-violet-400 border-t-transparent" />
        )}
      </div>

      {debouncedQuery.length < 2 && (
        <p className="text-xs text-muted-foreground px-1">
          {pageArticles?.length ? `Articles for this page` : "Type to search all articles"}
        </p>
      )}

      {debouncedQuery.length >= 2 && results?.length === 0 && !isFetching && (
        <div className="text-center py-6">
          <p className="text-sm text-muted-foreground">No results for "{debouncedQuery}"</p>
          <p className="text-xs text-muted-foreground mt-1">Try the Ask AI tab for a direct answer</p>
        </div>
      )}

      <div className="flex flex-col gap-1">
        {displayItems?.map((article) => (
          <button
            key={article.id}
            onClick={() => {
              if (debouncedQuery) logClick.mutate({ query: debouncedQuery, articleId: article.id });
              window.open(`/help/articles/${article.slug}`, "_blank");
            }}
            className="text-left rounded-lg border border-border bg-card px-3 py-2.5 hover:border-violet-200 hover:bg-violet-50 transition-colors"
          >
            <p className="text-sm font-medium text-foreground line-clamp-1">{article.title}</p>
            {article.summary && (
              <p className="text-xs text-muted-foreground mt-0.5 line-clamp-2">{article.summary}</p>
            )}
          </button>
        ))}
      </div>
    </div>
  );
}

/* ─── Ask AI Tab ─────────────────────────────────────────────────────────── */

type Message = { role: "user" | "assistant"; body: string; citedArticles?: CitedArticle[] };

const SUGGESTED_PROMPTS = [
  "How do I work the Needs Review queue?",
  "How do I enroll prospects into a sequence?",
  "What's a good SDR morning routine?",
  "How does the pipeline board work?",
];

function AskAITab({ pageKey }: { pageKey: string }) {
  const [conversationId, setConversationId] = useState<number | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);

  const startConv = trpc.helpCenter.startConversation.useMutation({ onError: (e) => toast.error(e.message) });
  const askAI = trpc.helpCenter.askAI.useMutation({ onError: (e) => toast.error(e.message) });

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  async function handleSend(override?: string) {
    const userMsg = (override ?? input).trim();
    if (!userMsg || isLoading) return;
    setInput("");
    setMessages((m) => [...m, { role: "user", body: userMsg }]);
    setIsLoading(true);

    try {
      let convId = conversationId;
      if (!convId) {
        const res = await startConv.mutateAsync();
        convId = res.conversationId;
        setConversationId(convId);
      }
      const res = await askAI.mutateAsync({ conversationId: convId, message: userMsg, pageKey });
      setMessages((m) => [
        ...m,
        { role: "assistant", body: res.answer, citedArticles: res.citedArticles },
      ]);
    } catch {
      setMessages((m) => [
        ...m,
        { role: "assistant", body: "Sorry, I couldn't process that. Please try again." },
      ]);
    } finally {
      setIsLoading(false);
    }
  }

  return (
    <div className="flex flex-col h-full">
      {/* Message list */}
      <div className="flex-1 overflow-y-auto flex flex-col gap-3 pb-2 min-h-0">
        {messages.length === 0 && (
          <div className="text-center py-8">
            <div className="w-12 h-12 rounded-full bg-violet-100 flex items-center justify-center mx-auto mb-3">
              <span className="text-2xl">🤖</span>
            </div>
            <p className="text-sm font-medium text-foreground">Ask me anything</p>
            <p className="text-xs text-muted-foreground mt-1">Your in-app SDR enablement coach — grounded in the Help articles.</p>
            <div className="flex flex-col gap-1.5 mt-4 px-2">
              {SUGGESTED_PROMPTS.map((p) => (
                <button
                  key={p}
                  onClick={() => handleSend(p)}
                  className="text-left text-xs text-violet-700 bg-violet-50 hover:bg-violet-100 border border-violet-100 rounded-lg px-3 py-2"
                >
                  {p}
                </button>
              ))}
            </div>
          </div>
        )}
        {messages.map((msg, i) => (
          <div
            key={i}
            className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}
          >
            <div
              className={`max-w-[85%] rounded-xl px-3 py-2 text-sm ${
                msg.role === "user"
                  ? "bg-violet-600 text-white"
                  : "bg-muted text-foreground"
              }`}
            >
              {msg.role === "user"
                ? <p className="whitespace-pre-wrap leading-relaxed">{msg.body}</p>
                : <ChatMarkdown text={msg.body} />}
              <CitedArticles articles={msg.citedArticles} className="text-xs mt-1 opacity-70" />
            </div>
          </div>
        ))}
        {isLoading && (
          <div className="flex justify-start">
            <div className="bg-muted rounded-xl px-3 py-2">
              <div className="flex gap-1">
                <span className="w-1.5 h-1.5 rounded-full bg-muted-foreground animate-bounce" style={{ animationDelay: "0ms" }} />
                <span className="w-1.5 h-1.5 rounded-full bg-muted-foreground animate-bounce" style={{ animationDelay: "150ms" }} />
                <span className="w-1.5 h-1.5 rounded-full bg-muted-foreground animate-bounce" style={{ animationDelay: "300ms" }} />
              </div>
            </div>
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {/* Input */}
      <div className="flex gap-2 pt-2 border-t border-border">
        <input aria-label="Ask a question"
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && !e.shiftKey && handleSend()}
          placeholder="Ask a question…"
          className="flex-1 rounded-lg border border-border bg-muted px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-violet-400"
          disabled={isLoading}
        />
        <button
          onClick={() => handleSend()}
          disabled={isLoading || !input.trim()}
          className="px-3 py-2 text-xs font-medium text-white bg-violet-600 hover:bg-violet-700 disabled:opacity-40 rounded-lg"
        >
          Send
        </button>
      </div>
    </div>
  );
}

/* ─── Guided Tours Tab ───────────────────────────────────────────────────── */

const TOUR_TYPE_LABEL: Record<string, string> = {
  onboarding: "🎓 Onboarding",
  feature: "⭐ Feature",
  whats_new: "🆕 What's New",
  custom: "🏆 Custom",
};

/** Top-level component so React hooks are called at the correct level. */
function TourCard({
  tour,
  prog,
}: {
  tour: any;
  prog?: { status: string } | undefined;
}) {
  const { startTour } = useTourEngine();
  const utils = trpc.useUtils();
  const [loading, setLoading] = useState(false);
  const isCompleted = prog?.status === "completed";
  const isInProgress = prog?.status === "in_progress";

  const handleStart = useCallback(async () => {
    setLoading(true);
    try {
      const full = await utils.tours.get.fetch({ id: tour.id });
      // The fetch returns DB-shaped rows whose `branchingRules` is `unknown`.
      // The Tour type the engine expects is a strict subset — cast is safe
      // because the engine only reads the fields declared on Tour/TourStep.
      startTour(full as unknown as Tour);
    } catch {
      // fall back silently
    } finally {
      setLoading(false);
    }
  }, [tour.id, utils, startTour]);

  return (
    <div className="rounded-lg border border-border bg-card px-3 py-2.5 flex items-start gap-3">
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="text-xs text-violet-600 dark:text-violet-400 font-medium">
            {TOUR_TYPE_LABEL[tour.type] ?? tour.type}
          </span>
          {isCompleted && (
            <span className="text-xs bg-green-100 text-green-700 px-1.5 py-0.5 rounded-full">✓ Done</span>
          )}
          {isInProgress && (
            <span className="text-xs bg-amber-100 text-amber-700 px-1.5 py-0.5 rounded-full">In progress</span>
          )}
        </div>
        <p className="text-sm font-medium text-foreground mt-0.5 line-clamp-1">{tour.name}</p>
        {tour.description && (
          <p className="text-xs text-muted-foreground mt-0.5 line-clamp-2">{tour.description}</p>
        )}
        {tour.estimatedMinutes && (
          <p className="text-xs text-muted-foreground mt-1">~{tour.estimatedMinutes} min</p>
        )}
      </div>
      <button
        onClick={handleStart}
        disabled={loading}
        className="flex-shrink-0 px-3 py-1.5 text-xs font-medium text-violet-600 dark:text-violet-400 border border-violet-200 hover:bg-violet-50 dark:hover:bg-violet-500/15 rounded-lg disabled:opacity-50"
      >
        {loading ? "Loading…" : isCompleted ? "Replay" : isInProgress ? "Resume" : "Start"}
      </button>
    </div>
  );
}

function ToursTab({ pageKey }: { pageKey: string }) {
  const { data: recommended } = trpc.tours.getRecommended.useQuery({ pageKey });
  const { data: allTours } = trpc.tours.list.useQuery({ type: "all", status: "published" });
  const { data: myProgress } = trpc.tours.getMyProgress.useQuery();

  const progressMap = Object.fromEntries((myProgress ?? []).map((p) => [p.tourId, p]));

  return (
    <div className="flex flex-col gap-4">
      {recommended && recommended.length > 0 && (
        <div>
          <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">
            Suggested for this page
          </p>
          <div className="flex flex-col gap-2">
            {recommended.map((tour) => (
              <TourCard key={tour.id} tour={tour} prog={progressMap[tour.id]} />
            ))}
          </div>
        </div>
      )}

      {allTours && allTours.length > 0 && (
        <div>
          <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">
            All tours
          </p>
          <div className="flex flex-col gap-2">
            {allTours.map((tour) => (
              <TourCard key={tour.id} tour={tour} prog={progressMap[tour.id]} />
            ))}
          </div>
        </div>
      )}

      {(!allTours || allTours.length === 0) && (
        <div className="text-center py-8">
          <p className="text-sm text-muted-foreground">No tours available yet</p>
          <p className="text-xs text-muted-foreground mt-1">Admins can create tours in Help Center → Tour Builder</p>
        </div>
      )}
    </div>
  );
}

/* ─── HelpDrawer ─────────────────────────────────────────────────────────── */

type Tab = "search" | "ask" | "tours";

export function HelpDrawer({ onClose }: { onClose: () => void }) {
  const [activeTab, setActiveTab] = useState<Tab>("search");
  const [location] = useLocation();
  const { isAdmin } = useWorkspaceRole();
  const pageKey = routeToPageKey(location);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const tabs: { id: Tab; label: string; icon: string }[] = [
    { id: "search", label: "Search", icon: "🔍" },
    { id: "ask", label: "Ask AI", icon: "🤖" },
    { id: "tours", label: "Tours", icon: "🎓" },
  ];

  return (
    <>
      {/* Backdrop */}
      <div aria-hidden="true"
        className="fixed inset-0 z-[9970] bg-black/20"
        onClick={onClose}
      />

      {/* Drawer */}
      {/* The full width of a phone; 380 px beside the page from sm up (G65). */}
      <div role="dialog" aria-label="Help Center" className="fixed right-0 top-0 bottom-0 z-[9975] w-full sm:w-[380px] bg-card shadow-2xl flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-border">
          <div className="flex items-center gap-2">
            <span className="text-violet-600 dark:text-violet-400 font-bold text-sm">Help Center</span>
            <span className="text-xs text-muted-foreground bg-muted px-1.5 py-0.5 rounded">{pageKey}</span>
            <button type="button" data-help-whats-new="" onClick={() => { onClose(); openWhatsNew(); }} className="text-xs text-primary hover:underline">What's new</button>
          </div>
          <button aria-label="Close"
            onClick={onClose}
            className="w-7 h-7 flex items-center justify-center rounded-lg hover:bg-muted text-muted-foreground hover:text-muted-foreground"
          >
            ✕
          </button>
        </div>

        {/* Tabs */}
        <div {...tablistProps("Help Center")} className="flex border-b border-border">
          {tabs.map((tab) => (
            <button {...tabProps(activeTab === tab.id)}
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`flex-1 flex items-center justify-center gap-1.5 py-2.5 text-xs font-medium transition-colors ${
                activeTab === tab.id
                  ? "text-violet-600 dark:text-violet-400 border-b-2 border-violet-600"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <span>{tab.icon}</span>
              {tab.label}
            </button>
          ))}
        </div>

        {/* Tab content */}
        <div className="flex-1 overflow-y-auto p-4 min-h-0">
          {activeTab === "search" && <SearchTab pageKey={pageKey} />}
          {activeTab === "ask" && <AskAITab pageKey={pageKey} />}
          {activeTab === "tours" && <ToursTab pageKey={pageKey} />}
        </div>

        {/* Footer */}
        <div className="px-4 py-2 border-t border-border flex items-center justify-between">
          <a
            href="/help"
            className="text-xs text-violet-600 dark:text-violet-400 hover:text-violet-800 dark:hover:text-violet-300 font-medium"
          >
            Open full Help Center →
          </a>
          {isAdmin && <a
            href="/tour-builder"
            className="text-xs text-muted-foreground hover:text-muted-foreground"
          >
            Build a tour
          </a>}
        </div>
      </div>
    </>
  );
}

/* ─── HelpButton ─────────────────────────────────────────────────────────── */

export function HelpButton() {
  const [open, setOpen] = useState(false);

  return (
    <>
      {/* Persistent ? button */}
      <button
        data-tour-id="help-button"
        onClick={() => setOpen(true)}
        className="fixed bottom-6 right-6 z-[9960] w-11 h-11 rounded-full bg-violet-600 hover:bg-violet-700 text-white shadow-lg flex items-center justify-center text-lg font-bold transition-transform hover:scale-105"
        title="Help & Tours"
        aria-label="Open Help Center"
      >
        ?
      </button>

      {open && <HelpDrawer onClose={() => setOpen(false)} />}
    </>
  );
}
