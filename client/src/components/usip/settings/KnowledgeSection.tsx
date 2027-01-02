/**
 * KnowledgeSection — Settings → Knowledge base (owner ask 2026-10-05:
 * "attach pdfs to provide full product/service/pricing/etc. knowledge to the
 * agent and to inform the AI generated outputs (emails, etc.) in general").
 *
 * Documents (PDF, .txt/.md, web pages) and the overview every AI prompt and
 * call carries. Admins manage; everyone can see what the AI knows and try a
 * search.
 *
 * With products in the catalog, a picker on top says whose knowledge this is:
 * the whole company's, or one product's, which only writing about that
 * product is given (owner, 2027-01-01).
 *
 * Four tabs since 2027-01-02 (owner: "much more robust so that Velocity
 * "knows" much more"): Facts asks what somebody selling it has to know, one
 * question at a time, and shows what is missing; Questions holds the answers
 * to give; Documents and Try it are what the page was.
 */
import { useCallback, useRef, useState } from "react";
import { useUnsavedChangesGuard } from "@/lib/leaveGuard";
import { trpc } from "@/lib/trpc";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { confirmAction, fmtDate } from "@/components/usip/Common";
import { ProductSelect, useProductChoices } from "@/components/usip/ProductSelect";
import { CoverageBar, FillIn, WhatIsMissing } from "@/components/usip/settings/knowledge/Coverage";
import { FactSheet, type Drafts } from "@/components/usip/settings/knowledge/FactSheet";
import { SitePages, type FoundPage } from "@/components/usip/settings/knowledge/SitePages";
import { Questions, type QuestionDraft } from "@/components/usip/settings/knowledge/Questions";
import { tablistProps, tabProps } from "@/lib/tabs";
import { QUESTION_TOPIC } from "@shared/knowledgeTopics";
import { urlParam, useUrlState } from "@/lib/urlState";
import { AlertTriangle, FileText, Globe, ListChecks, Loader2, RefreshCw, Search, Sparkles, Trash2, Upload } from "lucide-react";
import { isAdminRole } from "@shared/roleRank";

function Card({ title, sub, children }: { title: string; sub?: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-border/70 bg-card p-5 shadow-sm space-y-4">
      <div>
        <h2 className="text-[15px] font-semibold">{title}</h2>
        {sub && <p className="mt-0.5 text-xs text-muted-foreground">{sub}</p>}
      </div>
      {children}
    </section>
  );
}

const fmtSize = (n?: number | null) => (n == null ? "" : n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ""));
    r.onerror = () => reject(r.error ?? new Error("Could not read the file"));
    r.readAsDataURL(file);
  });
}

const TABS = [{ id: "facts", label: "Facts" }, { id: "questions", label: "Questions" }, { id: "documents", label: "Documents" }, { id: "try", label: "Try it" }] as const;
type Tab = (typeof TABS)[number]["id"];

export function KnowledgeSection() {
  const utils = trpc.useUtils();
  const me = trpc.profile.getMe.useQuery();
  const isAdmin = isAdminRole(me.data?.role);
  const products = useProductChoices();
  const [productId, setProductId] = useUrlState("product", urlParam.id());
  const [tab, setTab] = useUrlState<Tab>("tab", urlParam.oneOf(TABS.map((t) => t.id), "facts"));
  const product = productId == null ? undefined : products.all.find((p) => p.id === productId);
  const gone = productId != null && products.loaded && !product;
  const list = trpc.knowledgeBase.list.useQuery({ productId }, {
    // Poll while something is being read.
    refetchInterval: (q) => ((q.state.data as any)?.documents ?? []).some((d: any) => d.status === "processing") ? 3000 : false,
  });
  const refresh = () => { void utils.knowledgeBase.list.invalidate(); void utils.knowledgeBase.coverage.invalidate(); };

  const fileRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(0);
  const [url, setUrl] = useState("");
  // What was typed in each overview, so looking at another product's doesn't lose it.
  const [typed, setTyped] = useState<Record<string, string>>({});
  const whose = String(productId ?? "company");
  const summary = typed[whose] ?? null;
  const setSummaryOf = (key: string, text: string | null) =>
    setTyped(({ [key]: _was, ...rest }) => (text == null ? rest : { ...rest, [key]: text }));
  // And what was typed in each topic, and the question being written.
  const [facts, setFacts] = useState<Record<string, string>>({});
  const mine: Drafts = Object.fromEntries(Object.entries(facts).filter(([k]) => k.startsWith(`${whose}:`)).map(([k, v]) => [k.slice(whose.length + 1), v]));
  const setFact = (topic: string, text: string | null, of = whose) =>
    setFacts(({ [`${of}:${topic}`]: _was, ...rest }) => (text == null ? rest : { ...rest, [`${of}:${topic}`]: text }));
  const [question, setQuestion] = useState<QuestionDraft | null>(null);
  useUnsavedChangesGuard(Object.keys(facts).length > 0 || !!question);
  const [go, setGo] = useState<string | null>(null);
  const went = useCallback(() => setGo(null), []);
  const coverage = trpc.knowledgeBase.coverage.useQuery();
  const known = productId == null ? coverage.data?.company : coverage.data?.products.find((p) => p.id === productId);
  const suggestions = trpc.knowledgeBase.facts.useQuery({ productId }).data?.suggestions ?? [];
  const toRead = suggestions.filter((s) => s.topic === QUESTION_TOPIC).length;
  const selling = (coverage.data?.products ?? []).filter((p) => p.active);
  const [query, setQuery] = useState("");
  const [asked, setAsked] = useState("");

  // Failures are reported per file, with its name, by onFiles' catch.
  const upload = trpc.knowledgeBase.upload.useMutation({ meta: { silentError: true } });
  const addUrl = trpc.knowledgeBase.addUrl.useMutation({
    onSuccess: () => { setUrl(""); toast.success("Reading the page…"); refresh(); },
    onError: (e) => toast.error(e.message),
  });
  // The pages found on a site, for the product or the company they were looked up for.
  const [site, setSite] = useState<{ of: number | null; pages: FoundPage[] } | null>(null);
  const findPages = trpc.knowledgeBase.sitePages.useMutation({
    onSuccess: ({ pages }, sent) => setSite({ of: sent.productId ?? null, pages }),
    onError: (e) => toast.error(e.message),
  });
  const update = trpc.knowledgeBase.update.useMutation({ onSuccess: refresh, onError: (e) => toast.error(e.message) });
  const move = trpc.knowledgeBase.update.useMutation({
    onSuccess: (_r, sent) => {
      // The overview was drafted with this document in it, and goes on saying what it said.
      const description = data?.summary ? `The overview here may still mention what was in it. Read it through, or redraft it.` : undefined;
      toast.success(sent.productId == null ? "Moved: it is about the whole company now" : `Moved to ${products.nameOf(sent.productId) ?? "that product"}`, { description });
      refresh();
    },
    onError: (e) => toast.error(e.message),
  });
  const remove = trpc.knowledgeBase.remove.useMutation({ onSuccess: () => { toast.success("Document deleted"); refresh(); }, onError: (e) => toast.error(e.message) });
  const reread = trpc.knowledgeBase.refresh.useMutation({
    onSuccess: ({ result }) => {
      if (result === "changed") toast.success("Read again: the page has changed, and the AI uses what it says now.");
      if (result === "same") toast.success("Read again: it says the same as before.");
      refresh();
      void utils.knowledgeBase.facts.invalidate();
    },
    onError: (e) => { toast.error(e.message); refresh(); },
  });
  const saveSummary = trpc.knowledgeBase.saveSummary.useMutation({
    onSuccess: (_r, sent) => { toast.success("Overview saved"); setSummaryOf(String(sent.productId ?? "company"), null); refresh(); },
    onError: (e) => toast.error(e.message),
  });
  const genSummary = trpc.knowledgeBase.generateSummary.useMutation({
    onSuccess: (_r, sent) => { toast.success("Overview redrafted from your documents"); setSummaryOf(String(sent?.productId ?? "company"), null); refresh(); },
    onError: (e) => toast.error(e.message),
  });
  const search = trpc.knowledgeBase.search.useQuery({ query: asked, productId }, { enabled: asked.trim().length > 0 });

  const data = list.data;
  const everything = (data?.documents ?? []) as Record<string, any>[];
  const docs = everything.filter((d) => (d.productId ?? null) === productId);
  const readable = docs.filter((d) => d.status === "ready" && d.enabled).length;
  const shared = everything.filter((d) => d.productId == null && d.enabled && d.status === "ready").length;
  const website = product?.websiteUrl && !docs.some((d) => d.sourceUrl === product.websiteUrl) ? product.websiteUrl : null;
  /** Pages that say something else than when the overview was written. */
  const since = docs.filter((d) => d.enabled && d.changedAt && data?.summary && data.summaryUpdatedAt && new Date(d.changedAt) > new Date(data.summaryUpdatedAt));
  const maxBytes = data?.limits.maxUploadBytes ?? 20 * 1024 * 1024;
  const summaryText = summary ?? data?.summary ?? "";
  const summaryChanged = summary !== null && summary !== (data?.summary ?? "");
  useUnsavedChangesGuard(Object.keys(typed).some((k) => k !== whose) || summaryChanged);

  const onFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    for (const file of Array.from(files)) {
      if (file.size > maxBytes) { toast.error(`${file.name} is larger than 20 MB.`); continue; }
      setUploading((n) => n + 1);
      try {
        const base64 = await readBase64(file);
        await upload.mutateAsync({ fileName: file.name, mimeType: file.type, base64, productId });
        toast.success(`Reading ${file.name}…`);
      } catch (e: any) {
        toast.error(`${file.name}: ${e?.message ?? "upload failed"}`);
      } finally {
        setUploading((n) => n - 1);
        refresh();
      }
    }
    if (fileRef.current) fileRef.current.value = "";
  };

  return (
    <>
      <div className="shrink-0 px-4 sm:px-6 pt-4">
        <h1 className="text-xl font-semibold tracking-tight">Knowledge base</h1>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto bg-muted/40 mt-3 border-t border-border">
        <div className="mx-auto w-full max-w-4xl space-y-5 px-4 py-6 sm:px-6">
          {(products.any || productId != null) && (
            <section className="flex flex-col gap-3 rounded-xl border border-border/70 bg-card p-5 shadow-sm sm:flex-row sm:items-center">
              <div className="min-w-0 flex-1">
                <label htmlFor="knowledge-product" className="text-[13px] font-medium">What the AI knows about</label>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Facts about the whole company go into everything. Facts about one product go only into emails, replies and invites about it, so one product's prices never turn up in a message about another.
                </p>
              </div>
              <ProductSelect id="knowledge-product" value={productId} onChange={setProductId} none="The whole company" className="w-full sm:w-60" />
            </section>
          )}
          {gone ? (
            <section className="rounded-xl border border-border/70 bg-card p-8 text-center text-sm text-muted-foreground">
              There is no such product here. <button type="button" className="underline" onClick={() => setProductId(null)}>Show the whole company's</button>
            </section>
          ) : <>
          <div {...tablistProps("Knowledge base sections")} className="flex gap-1 overflow-x-auto overflow-y-hidden border-b">
            {TABS.map((t) => (
              <button key={t.id} type="button" {...tabProps(tab === t.id)} onClick={() => setTab(t.id)}
                className={cn("tap shrink-0 border-b-2 px-3 py-2 text-sm font-medium transition-colors", tab === t.id ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>
                {t.label}{t.id === "questions" && isAdmin && toRead > 0 && <span className="ml-1.5 rounded-full bg-primary/10 px-1.5 text-[11px] tabular-nums" title="Found in the documents, and waiting for you">{toRead}</span>}
              </button>
            ))}
          </div>

          {tab === "facts" && <>
            {known && (
              <Card title={product ? `What Velocity knows about ${product.name}` : "What Velocity knows about the company"}
                sub={product ? `All of this goes into what the AI writes about ${product.name}, beside what it knows about the company.` : "All of this goes into everything the AI writes, whatever it is selling."}>
                <WhatIsMissing of={known} productId={productId} canWrite={isAdmin} onDocuments={() => setTab("documents")}
                  onTopic={(key) => { if (mine[key] === undefined && !suggestions.some((s) => s.topic === key)) setFact(key, ""); setGo(key); }} />
                {isAdmin && <FillIn key={whose} productId={productId} documents={readable} waiting={suggestions.length} onDocuments={() => setTab("documents")} />}
              </Card>
            )}
            {productId == null && selling.length > 0 && (
              <Card title="Your products and services" sub="Each has its own facts, questions and documents, used only in writing about that one.">
                <ul className="divide-y divide-border/60">
                  {selling.map((p) => (
                    <li key={p.id}>
                      <button type="button" className="tap flex w-full items-center gap-3 rounded-md py-2.5 text-left hover:bg-muted/50" onClick={() => setProductId(p.id)}>
                        <span className="min-w-0 flex-1 break-words text-[13px] font-medium">{p.name}{isAdmin && p.waiting > 0 && <span className="ml-2 text-xs font-normal text-muted-foreground">{p.waiting} to read</span>}</span>
                        <CoverageBar known={p.known} of={p.of} className="w-20 shrink-0 sm:w-40" />
                        <span className="w-14 shrink-0 text-right text-xs text-muted-foreground tabular-nums">{p.known} of {p.of}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </Card>
            )}
            <Card title={product ? `The facts about ${product.name}` : "The facts about the company"}
              sub="Write them as you would tell a new colleague. Any of it can end up in an email, a call or the website chat, so put nothing here that a customer may not read.">
              <FactSheet key={whose} productId={productId} canWrite={isAdmin} drafts={mine} setDraft={(topic, text) => setFact(topic, text)} go={go} went={went} />
            </Card>
          </>}

          {tab === "questions" && (
            <Card title={product ? `Questions about ${product.name}` : "Questions people ask"}
              sub={product
                ? `What people ask about ${product.name}, and the answer to give. Used in replies, emails and the website chat where somebody asks it or something close to it.`
                : "What people ask whatever you are selling, and the answer to give. Used in replies, emails, calls and the website chat where somebody asks it or something close to it."}>
              <Questions productId={productId} name={product?.name} canWrite={isAdmin} anyProducts={products.any} draft={question} setDraft={setQuestion} />
            </Card>
          )}

          {tab === "documents" && <>
          <Card
            title={product ? `Documents about ${product.name}` : "Documents"}
            sub={product
              ? `Its product sheet, prices, FAQs and web pages. The AI uses them when it writes about ${product.name}${shared ? `, with the ${shared} document${shared === 1 ? "" : "s"} about the whole company` : ""}, and nowhere else. The phone agent doesn't search them.`
              : "Product sheets, pricing, service descriptions, policies, FAQs. Every AI writer in this workspace (emails, replies, sequences, campaigns, proposals) uses them, and the AI phone agent can search them during a call. PDFs with real text work best; scanned images can't be read."}
          >
            {isAdmin && (
              <div className="space-y-3">
                <div
                  className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border px-4 py-6 text-center"
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => { e.preventDefault(); void onFiles(e.dataTransfer.files); }}
                >
                  <Upload className="size-6 text-muted-foreground" />
                  <div className="text-[13px]">Drop files here, or</div>
                  <Button size="sm" variant="outline" disabled={uploading > 0} onClick={() => fileRef.current?.click()}>
                    {uploading > 0 ? <Loader2 className="size-3.5 animate-spin mr-1" /> : null} Choose files
                  </Button>
                  <input ref={fileRef} type="file" multiple accept=".pdf,.docx,.txt,.md,application/pdf,text/plain,text/markdown" className="hidden" onChange={(e) => void onFiles(e.target.files)} />
                  <div className="text-[11px] text-muted-foreground">PDF, Word, .txt or .md, up to 20 MB each, {data?.limits.maxDocuments ?? 100} documents in all.</div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Input aria-label="Page URL" className="min-w-0 flex-1 basis-56" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://yourcompany.com/pricing" />
                  <Button size="sm" variant="outline" className="gap-1.5 shrink-0" disabled={!/^https?:\/\/\S+\.\S+/.test(url.trim()) || addUrl.isPending}
                    onClick={() => addUrl.mutate({ url: url.trim(), productId })}>
                    <Globe className="size-3.5" /> Add web page
                  </Button>
                  <Button size="sm" variant="outline" className="gap-1.5 shrink-0" disabled={!/^https?:\/\/\S+\.\S+/.test(url.trim()) || findPages.isPending}
                    onClick={() => findPages.mutate({ url: url.trim(), productId })}>
                    {findPages.isPending ? <Loader2 className="size-3.5 animate-spin" /> : <ListChecks className="size-3.5" />} Find its pages
                  </Button>
                </div>
                {site && site.of === productId && <SitePages key={site.pages[0]?.url ?? ""} pages={site.pages} productId={productId} onDone={() => setSite(null)} />}
                {website && !(site && site.of === productId) && (
                  <button type="button" className="text-xs underline text-muted-foreground hover:text-foreground disabled:opacity-50" disabled={findPages.isPending}
                    onClick={() => findPages.mutate({ url: website, productId })}>
                    Choose pages of its website, {website.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "")}
                  </button>
                )}
              </div>
            )}

            {list.isLoading ? (
              <div className="h-20 animate-pulse rounded-lg bg-muted/60" />
            ) : docs.length === 0 ? (
              <div className="rounded-lg border border-dashed border-border px-4 py-8 text-center text-xs text-muted-foreground">
                No documents yet.{isAdmin ? "" : " An admin adds them."}
              </div>
            ) : (
              <div className="divide-y divide-border/60 rounded-lg border border-border/70">
                {docs.map((d) => (
                  <div key={d.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3.5 py-3 @4xl/page:flex-nowrap">
                    {d.sourceType === "url" ? <Globe className="size-4 shrink-0 text-muted-foreground" /> : <FileText className="size-4 shrink-0 text-muted-foreground" />}
                    <div className="min-w-0 flex-1 basis-[80%] @4xl/page:basis-0">
                      <div className="truncate text-[13px] font-medium" title={d.sourceUrl ?? d.title}>{d.title}</div>
                      <div className={cn("break-words text-xs", d.status === "failed" ? "text-rose-600 dark:text-rose-400" : "text-muted-foreground")}>
                        {d.status === "processing" && <><Loader2 className="mr-1 inline size-3 animate-spin" />Reading…</>}
                        {d.status === "failed" && (d.error ?? "Could not be read")}
                        {d.status === "ready" && [
                          d.pageCount ? `${d.pageCount} page${d.pageCount === 1 ? "" : "s"}` : null,
                          d.charCount ? `${d.charCount < 1000 ? d.charCount : `${Math.round(d.charCount / 1000)}k`} characters` : null,
                          fmtSize(d.sizeBytes) || null,
                          d.uploadedByName ? `added by ${d.uploadedByName}` : null,
                          d.sourceType === "url" && d.readAt ? (d.error ? `couldn't be read on ${fmtDate(d.triedAt)}, so what it said on ${fmtDate(d.readAt)} is used` : `read ${fmtDate(d.readAt)}`) : null,
                          d.changedAt ? `changed ${fmtDate(d.changedAt)}` : null,
                        ].filter(Boolean).join(" · ")}
                      </div>
                    </div>
                    {isAdmin && (
                      <>
                        {products.any && (
                          <ProductSelect value={d.productId ?? null} none="The whole company" label={`What ${d.title} is about`} className="h-8 w-auto min-w-24 flex-1 text-xs sm:w-40 sm:flex-none"
                            onChange={(to) => { if (to !== (d.productId ?? null)) move.mutate({ id: d.id, productId: to }); }} />
                        )}
                        {d.sourceType === "url" && (
                          <button type="button" aria-label={`Read ${d.title} again`} title="Read the page again"
                            className="shrink-0 rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                            onClick={() => reread.mutate({ id: d.id })}>
                            <RefreshCw className="size-4" />
                          </button>
                        )}
                        <label className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground" title="Off: kept, but no AI uses it">
                          <Switch checked={!!d.enabled} disabled={update.isPending} onCheckedChange={(v) => update.mutate({ id: d.id, enabled: v })} />
                          {d.enabled ? "In use" : "Off"}
                        </label>
                        <button type="button" aria-label={`Delete ${d.title}`}
                          className="shrink-0 rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-rose-600 dark:hover:text-rose-400"
                          onClick={() => confirmAction({ title: `Delete ${d.title}?`, description: "The AI stops using it. The original file is not kept, so upload it again to restore it.", confirmLabel: "Delete" }, () => remove.mutate({ id: d.id }))}>
                          <Trash2 className="size-4" />
                        </button>
                      </>
                    )}
                  </div>
                ))}
              </div>
            )}
          </Card>

          <Card
            title={product ? `Overview of ${product.name}` : "Overview"}
            sub={product
              ? "A short summary that goes with everything the AI writes about it: what it does, for whom, prices and key terms. Drafted from its documents when the first one is added; edit it, or redraft it after adding more."
              : "A short summary every AI prompt and every call carries: what you offer, to whom, prices and key terms. Drafted from your documents when the first one is added; edit it, or redraft it after adding documents. Details beyond it are looked up from the documents as needed."}
          >
            {since.length > 0 && (
              <p className="mb-2 flex items-start gap-1.5 text-xs text-muted-foreground"><AlertTriangle className="mt-px size-3.5 shrink-0 text-amber-500" />
                <span className="min-w-0 break-words">{since.length === 1 ? since[0].title : `${since.length} pages`} changed after this was written. Read it through, or redraft it.</span></p>
            )}
            <textarea aria-label="Overview"
              value={summaryText}
              onChange={(e) => setSummaryOf(whose, e.target.value)}
              readOnly={!isAdmin || !data}
              rows={9}
              maxLength={data?.limits.summaryMaxChars ?? 2500}
              placeholder={docs.length ? "No overview yet: redraft it from your documents." : "Add a document and an overview is drafted from it."}
              className="w-full rounded-md border border-border bg-background px-3 py-2 text-[13px] outline-none focus:ring-2 focus:ring-ring"
            />
            <div className="flex flex-wrap items-center gap-2">
              {isAdmin && (
                <>
                  <Button size="sm" disabled={!summaryChanged || saveSummary.isPending} onClick={() => saveSummary.mutate({ summary: summaryText, productId })}>Save</Button>
                  <Button size="sm" variant="outline" className="gap-1.5" disabled={genSummary.isPending || !readable}
                    onClick={() => confirmAction({ title: "Redraft the overview?", description: "It replaces the current overview, including your edits.", confirmLabel: "Redraft" }, () => genSummary.mutate({ productId }))}>
                    {genSummary.isPending ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />} Redraft from documents
                  </Button>
                </>
              )}
              <span className="text-[11px] text-muted-foreground">
                {summaryText.length}/{data?.limits.summaryMaxChars ?? 2500}
                {data?.summaryUpdatedAt ? ` · updated ${new Date(data.summaryUpdatedAt).toLocaleString()}` : ""}
              </span>
            </div>
          </Card>

          </>}

          {tab === "try" && <Card title="Try it" sub={product
            ? `Ask a question the way a prospect would. This is what Velocity finds for a message about ${product.name}. What is written under Facts goes along with it, whatever is asked.`
            : "Ask a question the way a prospect would. This is what an email writer or the phone agent would find. What is written under Facts goes along with it, whatever is asked."}>
            <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); setAsked(query.trim()); }}>
              <Input aria-label="Question" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="How much is the enterprise plan?" />
              <Button size="sm" type="submit" variant="outline" className="gap-1.5 shrink-0" disabled={!query.trim()}><Search className="size-3.5" /> Search</Button>
            </form>
            {asked && (
              search.isLoading ? <div className="h-16 animate-pulse rounded-lg bg-muted/60" /> :
              (search.data?.passages ?? []).length === 0 ? (
                <p className="text-xs text-muted-foreground">No question or document matches. The AI goes by what is under Facts, and where that doesn't answer it, it says the team will follow up.</p>
              ) : (
                <div className="space-y-2">
                  {(search.data?.passages ?? []).map((p, i) => (
                    <div key={i} className="rounded-md border border-border/70 bg-muted/30 px-3 py-2">
                      <div className="text-[11px] font-medium text-muted-foreground">{p.title}{p.page ? `, page ${p.page}` : ""}</div>
                      <div className="mt-0.5 whitespace-pre-wrap text-xs">{p.content}</div>
                    </div>
                  ))}
                </div>
              )
            )}
          </Card>}
          </>}
        </div>
      </div>
    </>
  );
}
