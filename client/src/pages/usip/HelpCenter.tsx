/**
 * Help Center — full-page knowledge base
 *
 * Tabs:
 *  1. Browse — category grid + article list with search
 *  2. Ask AI — full-width conversational AI helper
 *  3. Guided Tours — all tours with progress indicators
 *  4. Admin (admin-only) — article authoring + category management + insights
 */

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { EmptyState, PageHeader, Shell } from "@/components/usip/Shell";
import { useTourEngine, type Tour } from "@/components/usip/TourEngine";
import { ChatMarkdown } from "@/components/usip/ChatMarkdown";
import { trpc } from "@/lib/trpc";
import { Link } from "wouter";
import {
  BookOpen,
  Bot,
  ChevronRight,
  Edit,
  GraduationCap,
  KanbanSquare,
  Layers,
  Loader2,
  Mail,
  Plus,
  Radar,
  Rocket,
  Search,
  Settings,
  ThumbsDown,
  ThumbsUp,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { askBeforeLeaving, useUnsavedChangesGuard } from "@/lib/leaveGuard";
import { typedIn } from "@/hooks/useFormFrom";
import { confirmAction } from "@/components/usip/Common";
import { isAdminRole } from "@shared/roleRank";
import { tablistProps, tabProps } from "@/lib/tabs";
import { CitedArticles, type CitedArticle } from "@/components/usip/CitedArticles";
import { FailedLoadsBanner } from "@/components/usip/QueryState";

/* ─── Types ──────────────────────────────────────────────────────────────── */

type Tab = "browse" | "ask" | "tours" | "admin";

/**
 * Map a help-category name to a crisp Lucide icon. Categories were stored
 * with emoji glyphs, which render inconsistently across platforms and ignore
 * theming — this keeps the help center on the same icon language as the rest
 * of the app. Falls back to a neutral Layers icon.
 */
function categoryIcon(name?: string) {
  const n = (name ?? "").toLowerCase();
  if (/(start|begin|setup|onboard|welcome)/.test(n)) return Rocket;
  if (/(prospect|lead|discover|find)/.test(n)) return Radar;
  if (/(crm|pipeline|deal|account|contact|opportunit)/.test(n)) return KanbanSquare;
  if (/(sequence|email|outreach|engage|campaign|message)/.test(n)) return Mail;
  if (/(are|engine|autonomous|\bai\b|agent|automat)/.test(n)) return Bot;
  if (/(playbook|guide|best|how|tip|reference)/.test(n)) return BookOpen;
  return Layers;
}

/* ─── Browse Tab ─────────────────────────────────────────────────────────── */

function BrowseTab() {
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<number | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setDebouncedQuery(query), 300);
    return () => clearTimeout(timerRef.current);
  }, [query]);

  const { data: categories } = trpc.helpCenter.listCategories.useQuery();
  const { data: articles, isFetching } = trpc.helpCenter.searchArticles.useQuery(
    { query: debouncedQuery, categoryId: selectedCategory ?? undefined, limit: 20 },
    { enabled: debouncedQuery.length >= 2 },
  );
  const { data: allArticles } = trpc.helpCenter.listArticles.useQuery(
    { status: "published", categoryId: selectedCategory ?? undefined, limit: 500 },
    { enabled: debouncedQuery.length < 2 },
  );

  const displayArticles = debouncedQuery.length >= 2 ? articles : allArticles;

  // Search telemetry. Nothing the reader did depends on it landing, so a failed
  // write must not put an error in front of someone looking for help.
  const logClick = trpc.helpCenter.logSearchClick.useMutation({ meta: { silentError: true } });

  return (
    <div className="flex flex-col gap-6">
      {/* Search bar */}
      <div className="relative max-w-xl">
        <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
        <Input aria-label="Search all articles"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search all articles…"
          className="pl-9 pr-8"
        />
        {isFetching && (
          <Loader2 className="absolute right-3 top-2.5 h-4 w-4 animate-spin text-violet-400" />
        )}
      </div>

      {/* Category chips */}
      {categories && categories.length > 0 && (
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => setSelectedCategory(null)}
            className={`px-3 py-1 rounded-full text-xs font-medium border transition-colors ${
              selectedCategory === null
                ? "bg-primary text-primary-foreground border-primary"
                : "bg-card text-muted-foreground border-border hover:border-primary/40"
            }`}
          >
            All
          </button>
          {categories.map((cat) => (
            <button
              key={cat.id}
              onClick={() => setSelectedCategory(cat.id === selectedCategory ? null : cat.id)}
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium border transition-colors ${
                selectedCategory === cat.id
                  ? "bg-primary text-primary-foreground border-primary"
                  : "bg-card text-muted-foreground border-border hover:border-primary/40"
              }`}
            >
              {(() => { const Ico = categoryIcon(cat.name); return <Ico className="size-3.5" />; })()}
              {cat.name}
            </button>
          ))}
        </div>
      )}

      {/* Article grid */}
      {displayArticles && displayArticles.length === 0 && (
        <EmptyState
          icon={BookOpen}
          title="No articles found"
          description="Try a different search term or category"
        />
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {displayArticles?.map((article) => (
          // wouter <Link>, not a bare <a>: an <a> forces a full page reload
          // (losing app state) even now that the route exists.
          <Link
            key={article.id}
            href={`/help/articles/${article.slug}`}
            onClick={() => {
              if (debouncedQuery) logClick.mutate({ query: debouncedQuery, articleId: article.id });
            }}
            className="block rounded-xl border border-border bg-card p-4 hover:border-violet-300 hover:shadow-sm transition-all group cursor-pointer"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex-1 min-w-0">
                <p className="text-sm font-semibold text-foreground group-hover:text-violet-700 line-clamp-2">
                  {article.title}
                </p>
                {article.summary && (
                  <p className="text-xs text-muted-foreground mt-1 line-clamp-3">{article.summary}</p>
                )}
              </div>
              <ChevronRight className="h-4 w-4 text-muted-foreground group-hover:text-violet-400 flex-shrink-0 mt-0.5" />
            </div>
            <div className="flex items-center gap-2 mt-3">
              {article.readingTimeMinutes && (
                <span className="text-xs text-muted-foreground">{article.readingTimeMinutes} min read</span>
              )}
              {(article.helpfulCount + article.notHelpfulCount) > 0 && (
                <span className="text-xs text-muted-foreground">
                  👍 {Math.round((article.helpfulCount / (article.helpfulCount + article.notHelpfulCount)) * 100)}%
                </span>
              )}
            </div>
          </Link>
        ))}
      </div>
    </div>
  );
}

/* ─── Ask AI Tab (full page) ─────────────────────────────────────────────── */

type Message = { role: "user" | "assistant"; body: string; citedArticles?: CitedArticle[] };

function AskAITab() {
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

  // `override` is a suggested question: pressing one asks it, as the Help
  // drawer's suggestions do. They only copied the text into the box, so the
  // click looked like it did nothing (tracker 2026-11-06, item 15).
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
      const res = await askAI.mutateAsync({ conversationId: convId, message: userMsg });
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
    <div className="flex flex-col h-[calc(100vh-220px)] max-w-2xl mx-auto">
      <div className="flex-1 overflow-y-auto flex flex-col gap-4 pb-4 min-h-0">
        {messages.length === 0 && (
          <div className="text-center py-16">
            <div className="w-16 h-16 rounded-full bg-violet-100 flex items-center justify-center mx-auto mb-4">
              <Bot className="h-8 w-8 text-violet-600" />
            </div>
            <h3 className="text-lg font-semibold text-foreground">Ask me anything</h3>
            <p className="text-sm text-muted-foreground mt-1 max-w-sm mx-auto">
              I have full knowledge of the platform. Ask about features, workflows, or how to accomplish specific tasks.
            </p>
            <div className="flex flex-wrap gap-2 justify-center mt-4">
              {[
                "How do I create a sequence?",
                "What is the Revenue Engine?",
                "How does lead scoring work?",
                "How do I set up email integration?",
              ].map((q) => (
                <button
                  key={q}
                  onClick={() => void handleSend(q)}
                  disabled={isLoading}
                  className="px-3 py-1.5 text-xs text-violet-600 dark:text-violet-400 border border-violet-200 rounded-full hover:bg-violet-50 dark:hover:bg-violet-500/15"
                >
                  {q}
                </button>
              ))}
            </div>
          </div>
        )}
        {messages.map((msg, i) => (
          <div key={i} className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}>
            <div
              className={`max-w-[80%] rounded-2xl px-4 py-3 text-sm ${
                msg.role === "user"
                  ? "bg-primary text-primary-foreground"
                  : "bg-card border border-border text-foreground shadow-sm"
              }`}
            >
              {/* The assistant's answers through the same renderer as the Help
                  drawer and the AI Assistant: printed raw, every **bold** run-in
                  showed its asterisks (tracker 2026-11-06, item 4). */}
              {msg.role === "user"
                ? <p className="whitespace-pre-wrap leading-relaxed">{msg.body}</p>
                : <ChatMarkdown text={msg.body} />}
              <CitedArticles articles={msg.citedArticles} className="text-xs mt-2 opacity-70" />
            </div>
          </div>
        ))}
        {isLoading && (
          <div className="flex justify-start">
            <div className="bg-card border border-border rounded-2xl px-4 py-3 shadow-sm">
              <div className="flex gap-1 items-center">
                <Loader2 className="h-3 w-3 animate-spin text-violet-400" />
                <span className="text-xs text-muted-foreground ml-1">Thinking…</span>
              </div>
            </div>
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      <div className="flex gap-2 pt-3 border-t border-border">
        <Input aria-label="Ask a question"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && !e.shiftKey && handleSend()}
          placeholder="Ask a question about the platform…"
          disabled={isLoading}
          className="flex-1"
        />
        <Button
          // Wrapped: passed bare, handleSend would get the click event as its override.
          onClick={() => void handleSend()}
          disabled={isLoading || !input.trim()}
          className="bg-primary hover:bg-primary/90 text-primary-foreground"
        >
          Send
        </Button>
      </div>
    </div>
  );
}

/* ─── Guided Tours Tab ───────────────────────────────────────────────────── */

/** Fetches the full tour (with steps) then hands it to the TourEngine. */
function TourStartButton({ tourId, label }: { tourId: number; label: string }) {
  const { startTour } = useTourEngine();
  const utils = trpc.useUtils();
  const [loading, setLoading] = useState(false);
  const handleStart = useCallback(async () => {
    setLoading(true);
    try {
      const full = await utils.tours.get.fetch({ id: tourId });
      // DB rows have `branchingRules: unknown`; the engine reads only the
      // declared TourStep fields so the cast is safe.
      startTour(full as unknown as Tour);
    } catch {
      // fall back silently
    } finally {
      setLoading(false);
    }
  }, [tourId, startTour, utils]);
  return (
    <Button
      size="sm"
      variant="outline"
      className="text-violet-600 dark:text-violet-400 border-violet-200 hover:bg-violet-50 dark:hover:bg-violet-500/15 h-7 text-xs"
      onClick={handleStart}
      disabled={loading}
    >
      {loading ? "Loading…" : label}
    </Button>
  );
}

function ToursTab() {
  const { data: allTours } = trpc.tours.list.useQuery({ type: "all", status: "published" });
  const { data: myProgress } = trpc.tours.getMyProgress.useQuery();

  const progressMap = Object.fromEntries((myProgress ?? []).map((p) => [p.tourId, p]));

  const typeLabel: Record<string, string> = {
    onboarding: "🎓 Onboarding",
    feature: "⭐ Feature",
    whats_new: "🆕 What's New",
    custom: "🏆 Custom",
  };

  const grouped = (allTours ?? []).reduce<Record<string, typeof allTours>>((acc, tour) => {
    const key = tour.type ?? "custom";
    if (!acc[key]) acc[key] = [];
    acc[key]!.push(tour);
    return acc;
  }, {});

  return (
    <div className="flex flex-col gap-8">
      {Object.entries(grouped).map(([type, tours]) => (
        <div key={type}>
          <h3 className="text-sm font-semibold text-foreground mb-3">
            {typeLabel[type] ?? type}
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {tours?.map((tour) => {
              const prog = progressMap[tour.id];
              const isCompleted = prog?.status === "completed";
              const isInProgress = prog?.status === "in_progress";
              return (
                <div
                  key={tour.id}
                  className="rounded-xl border border-border bg-card p-4 flex flex-col gap-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-semibold text-foreground line-clamp-1">{tour.name}</p>
                      {tour.description && (
                        <p className="text-xs text-muted-foreground mt-1 line-clamp-2">{tour.description}</p>
                      )}
                    </div>
                    {isCompleted && (
                      <span className="text-xs bg-green-100 text-green-700 px-2 py-0.5 rounded-full flex-shrink-0">✓ Done</span>
                    )}
                    {isInProgress && (
                      <span className="text-xs bg-amber-100 text-amber-700 px-2 py-0.5 rounded-full flex-shrink-0">In progress</span>
                    )}
                  </div>
                  <div className="flex items-center justify-between">
                    {tour.estimatedMinutes ? (
                      <span className="text-xs text-muted-foreground">~{tour.estimatedMinutes} min</span>
                    ) : (
                      <span />
                    )}
                    <TourStartButton
                      tourId={tour.id}
                      label={isCompleted ? "Replay" : isInProgress ? "Resume" : "Start"}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ))}

      {(!allTours || allTours.length === 0) && (
        <EmptyState
          icon={GraduationCap}
          title="No tours yet"
          description="Admins can create guided tours in the Admin tab"
        />
      )}
    </div>
  );
}

/* ─── Admin Tab ──────────────────────────────────────────────────────────── */

function AdminTab() {
  const [view, setView] = useState<"articles" | "categories" | "insights">("articles");
  const [editArticle, setEditArticle] = useState<any | null>(null);
  const [isNew, setIsNew] = useState(false);

  // Every status, and every article: the default was published-only and the
  // first 50, so drafts never showed here (G59).
  const { data: articles, refetch } = trpc.helpCenter.listArticles.useQuery({ status: "all", limit: 500 });
  const { data: categories } = trpc.helpCenter.listCategories.useQuery();
  const { data: insights } = trpc.helpCenter.getInsights.useQuery();

  const deleteMut = trpc.helpCenter.deleteArticle.useMutation({
    onSuccess: () => { toast.success("Article deleted"); refetch(); },
    onError: (e) => toast.error(e.message),
  });

  const handleSaved = () => { refetch(); setEditArticle(null); setIsNew(false); };
  const handleCancel = () => { setEditArticle(null); setIsNew(false); };

  if (editArticle !== null || isNew) {
    return (
      <div>
        <button
          onClick={() => askBeforeLeaving(handleCancel)}
          className="text-xs text-violet-600 dark:text-violet-400 hover:text-violet-800 dark:hover:text-violet-300 mb-4 flex items-center gap-1"
        >
          ← Back to articles
        </button>
        <h3 className="text-sm font-semibold text-foreground mb-4">
          {isNew ? "New Article" : `Edit: ${editArticle.title}`}
        </h3>
        <ArticleForm
          editArticle={editArticle}
          isNew={isNew}
          categories={categories}
          onCancel={handleCancel}
          onSaved={handleSaved}
        />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {/* Sub-nav */}
      <div {...tablistProps("Help Center view")} className="flex gap-1 border-b border-border pb-1">
        {(["articles", "categories", "insights"] as const).map((v) => (
          <button {...tabProps(view === v)}
            key={v}
            onClick={() => setView(v)}
            className={`px-3 py-1.5 text-xs font-medium rounded-lg capitalize transition-colors ${
              view === v ? "bg-violet-100 text-violet-700" : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {v}
          </button>
        ))}
        <div className="ml-auto">
          <Button
            size="sm"
            className="bg-primary hover:bg-primary/90 text-primary-foreground h-7 text-xs"
            onClick={() => { setIsNew(true); setEditArticle(null); }}
          >
            <Plus className="h-3 w-3 mr-1" /> New Article
          </Button>
        </div>
      </div>

      {/* Articles list */}
      {view === "articles" && (
        <div className="flex flex-col gap-1">
          {articles?.map((article) => (
            <div
              key={article.id}
              className="flex items-center gap-3 px-3 py-2 rounded-lg border border-border bg-card hover:border-violet-100"
            >
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium text-foreground line-clamp-1">{article.title}</p>
                <div className="flex items-center gap-2 mt-0.5">
                  <span className={`text-xs px-1.5 py-0.5 rounded-full ${
                    article.status === "published" ? "bg-green-100 text-green-700" :
                    article.status === "draft" ? "bg-amber-100 text-amber-700" :
                    "bg-muted text-muted-foreground"
                  }`}>
                    {article.status}
                  </span>
                  {article.viewCount !== undefined && (
                    <span className="text-xs text-muted-foreground">{article.viewCount} views</span>
                  )}
                </div>
              </div>
              <div className="flex gap-1">
                <Button aria-label="Edit article"
                  size="sm"
                  variant="ghost"
                  className="h-7 w-7 p-0 text-muted-foreground hover:text-violet-600 dark:hover:text-violet-400"
                  onClick={() => { setEditArticle(article); setIsNew(false); }}
                >
                  <Edit className="h-3.5 w-3.5" />
                </Button>
                <Button aria-label="Delete article"
                  size="sm"
                  variant="ghost"
                  className="h-7 w-7 p-0 text-muted-foreground hover:text-red-600 dark:hover:text-red-400"
                  onClick={() => {
                    confirmAction({ title: "Delete this article?", description: "This help article will be permanently deleted. This cannot be undone.", confirmLabel: "Delete" }, () => { deleteMut.mutate({ id: article.id }); });
                  }}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          ))}
          {(!articles || articles.length === 0) && (
            <EmptyState
              icon={BookOpen}
              title="No articles yet"
              description="Click New Article to create your first help article"
            />
          )}
        </div>
      )}

      {/* Categories */}
      {view === "categories" && (
        <div className="flex flex-col gap-2">
          {categories?.map((cat) => (
            <div key={cat.id} className="flex items-center gap-3 px-3 py-2 rounded-lg border border-border bg-card">
              <span className="size-8 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
                {(() => { const Ico = categoryIcon(cat.name); return <Ico className="size-4 text-primary" />; })()}
              </span>
              <div className="flex-1">
                <p className="text-sm font-medium text-foreground">{cat.name}</p>
                {/* helpCategories has no `description` column. If/when one
                    is added via migration, render it here. */}
              </div>
            </div>
          ))}
          {(!categories || categories.length === 0) && (
            <p className="text-sm text-muted-foreground text-center py-8">No categories yet</p>
          )}
        </div>
      )}

      {/* Insights */}
      {view === "insights" && insights && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="rounded-xl border border-border bg-card p-4">
            <h4 className="text-sm font-semibold text-foreground mb-3">Top Searches</h4>
            <div className="flex flex-col gap-1">
              {insights.topSearches?.map((s: any, i: number) => (
                <div key={i} className="flex items-center justify-between text-xs">
                  <span className="text-foreground">{s.query}</span>
                  <span className="text-muted-foreground">{s.count}x</span>
                </div>
              ))}
            </div>
          </div>
          <div className="rounded-xl border border-border bg-card p-4">
            <h4 className="text-sm font-semibold text-foreground mb-3">Unanswered Questions</h4>
            <div className="flex flex-col gap-1">
              {insights.unansweredQuestions?.map((q: any, i: number) => (
                <div key={i} className="flex items-center justify-between text-xs">
                  <span className="text-foreground line-clamp-1">{q.query}</span>
                  <span className="text-muted-foreground">{q.count}x</span>
                </div>
              ))}
            </div>
          </div>
          <div className="rounded-xl border border-border bg-card p-4">
            <h4 className="text-sm font-semibold text-foreground mb-3">Most Helpful Articles</h4>
            <div className="flex flex-col gap-1">
              {insights.mostHelpful?.map((a: any, i: number) => (
                <div key={i} className="flex items-center justify-between text-xs">
                  <span className="text-foreground line-clamp-1">{a.title}</span>
                  <span className="text-green-700 dark:text-green-400">👍 {a.helpfulPct}%</span>
                </div>
              ))}
            </div>
          </div>
          <div className="rounded-xl border border-border bg-card p-4">
            <h4 className="text-sm font-semibold text-foreground mb-3">Needs Improvement</h4>
            <div className="flex flex-col gap-1">
              {insights.needsImprovement?.map((a: any, i: number) => (
                <div key={i} className="flex items-center justify-between text-xs">
                  <span className="text-foreground line-clamp-1">{a.title}</span>
                  <span className="text-red-600 dark:text-red-400">👎 {a.unhelpfulPct}%</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ─── Article Form (top-level to satisfy React hooks rules) ─────────────── */

interface ArticleFormProps {
  editArticle: any | null;
  isNew: boolean;
  categories: { id: number; name: string }[] | undefined;
  onCancel: () => void;
  onSaved: () => void;
}

function ArticleForm({ editArticle, isNew, categories, onCancel, onSaved }: ArticleFormProps) {
  const [form, setForm] = useState({
    title: editArticle?.title ?? "",
    slug: editArticle?.slug ?? "",
    summary: editArticle?.summary ?? "",
    bodyMarkdown: editArticle?.bodyMarkdown ?? "",
    categoryId: editArticle?.categoryId?.toString() ?? "",
    status: editArticle?.status ?? "draft",
    pageKeys: editArticle?.pageKeys ?? [],
    readingTimeMinutes: editArticle?.readingTimeMinutes?.toString() ?? "",
  });
  const [opened] = useState(form);
  useUnsavedChangesGuard(typedIn(form, opened).length > 0, "This article isn't saved yet. Leave without saving it?");

  const createMut = trpc.helpCenter.createArticle.useMutation({
    onSuccess: () => { toast.success("Article created"); onSaved(); },
    onError: (e) => toast.error(e.message),
  });
  const updateMut = trpc.helpCenter.updateArticle.useMutation({
    onSuccess: () => { toast.success("Article updated"); onSaved(); },
    onError: (e) => toast.error(e.message),
  });

  function save() {
    const payload = {
      title: form.title,
      slug: form.slug || form.title.toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9-]/g, ""),
      summary: form.summary || undefined,
      bodyMarkdown: form.bodyMarkdown,
      categoryId: form.categoryId ? parseInt(form.categoryId) : undefined,
      status: form.status as "draft" | "published" | "archived",
      pageKeys: form.pageKeys,
      readingTimeMinutes: form.readingTimeMinutes ? parseInt(form.readingTimeMinutes) : undefined,
    };
    if (isNew) {
      createMut.mutate(payload);
    } else {
      updateMut.mutate({ id: editArticle.id, ...payload });
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-4">
        <div>
          <Label>Title</Label>
          <Input aria-label="Title" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="Article title" />
        </div>
        <div>
          <Label>Slug</Label>
          <Input aria-label="Slug" value={form.slug} onChange={(e) => setForm({ ...form, slug: e.target.value })} placeholder="auto-generated-from-title" />
        </div>
      </div>
      <div>
        <Label>Summary</Label>
        <Input aria-label="Summary" value={form.summary} onChange={(e) => setForm({ ...form, summary: e.target.value })} placeholder="One-line description shown in search results" />
      </div>
      <div>
        <Label>Body (Markdown)</Label>
        <Textarea aria-label="Body (Markdown)"
          value={form.bodyMarkdown}
          onChange={(e) => setForm({ ...form, bodyMarkdown: e.target.value })}
          rows={12}
          placeholder="Write article content in Markdown…"
          className="font-mono text-xs"
        />
      </div>
      <div className="grid grid-cols-3 gap-4">
        <div>
          <Label>Category</Label>
          <Select value={form.categoryId} onValueChange={(v) => setForm({ ...form, categoryId: v })}>
            <SelectTrigger><SelectValue placeholder="Select category" /></SelectTrigger>
            <SelectContent>
              {categories?.map((c) => (
                <SelectItem key={c.id} value={c.id.toString()}>{c.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label>Status</Label>
          <Select value={form.status} onValueChange={(v) => setForm({ ...form, status: v })}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="draft">Draft</SelectItem>
              <SelectItem value="published">Published</SelectItem>
              <SelectItem value="archived">Archived</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label>Reading time (min)</Label>
          <Input aria-label="Reading time (min)"
            type="number"
            value={form.readingTimeMinutes}
            onChange={(e) => setForm({ ...form, readingTimeMinutes: e.target.value })}
            placeholder="5"
          />
        </div>
      </div>
      <div className="flex gap-2 justify-end">
        <Button variant="outline" onClick={onCancel}>Cancel</Button>
        <Button
          className="bg-primary hover:bg-primary/90 text-primary-foreground"
          onClick={save}
          disabled={createMut.isPending || updateMut.isPending}
        >
          {(createMut.isPending || updateMut.isPending) && <Loader2 className="h-3 w-3 animate-spin mr-1" />}
          {isNew ? "Create Article" : "Save Changes"}
        </Button>
      </div>
    </div>
  );
}

/* ─── Help Center Page ───────────────────────────────────────────────────── */

export default function HelpCenterPage() {
  const [activeTab, setActiveTab] = useState<Tab>("browse");
  // WORKSPACE role, not the global auth.me role — auth.me's `role` is the
  // platform-level field ("user"/"admin"), so a workspace admin whose global
  // role is "user" lost the Admin tab, and "owner" is not a role value at
  // all (audit 2026-09-20).
  const { data: me } = trpc.profile.getMe.useQuery();
  const isAdmin = isAdminRole((me as any)?.role);

  const tabs: { id: Tab; label: string; icon: React.ReactNode; adminOnly?: boolean }[] = [
    { id: "browse", label: "Browse Articles", icon: <BookOpen className="h-4 w-4" /> },
    { id: "ask", label: "Ask AI", icon: <Bot className="h-4 w-4" /> },
    { id: "tours", label: "Guided Tours", icon: <GraduationCap className="h-4 w-4" /> },
    { id: "admin", label: "Admin", icon: <Settings className="h-4 w-4" />, adminOnly: true },
  ];

  const visibleTabs = tabs.filter((t) => !t.adminOnly || isAdmin);

  return (
    <Shell title="Help Center">
      <PageHeader
        title="Help Center"
        description="Search articles, ask the AI assistant, or take a guided tour to learn the platform."
        pageKey="help"
      />
      {/* A failed load says so instead of showing an empty page (audit X1.6). */}
      <div className="px-4 md:px-6 pt-2 empty:hidden"><FailedLoadsBanner /></div>

      {/* Tab bar */}
      <div {...tablistProps("Help Center sections")} className="flex shrink-0 gap-1 border-b border-border mb-6 px-6">
        {visibleTabs.map((tab) => (
          <button {...tabProps(activeTab === tab.id)}
            key={tab.id}
            onClick={() => { if (tab.id !== activeTab) askBeforeLeaving(() => setActiveTab(tab.id)); }}
            className={`flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 transition-colors ${
              activeTab === tab.id
                ? "border-primary text-primary"
                : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
          >
            {tab.icon}
            {tab.label}
          </button>
        ))}
      </div>

      <div className="px-6 pb-8">
        {activeTab === "browse" && <BrowseTab />}
        {activeTab === "ask" && <AskAITab />}
        {activeTab === "tours" && <ToursTab />}
        {activeTab === "admin" && isAdmin && <AdminTab />}
      </div>
    </Shell>
  );
}
