/**
 * How much Velocity knows about the company or a product, what is missing, and
 * where each missing thing is written (owner, 2027-01-02).
 */
import { ArrowRight, Loader2, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { trpc } from "@/lib/trpc";
import type { KnowledgeCoverage } from "@shared/knowledgeTopics";

export function CoverageBar({ known, of, className = "" }: { known: number; of: number; className?: string }) {
  return (
    <div className={`h-1.5 overflow-hidden rounded-full bg-muted ${className}`} role="img" aria-label={`${known} of ${of} known`}>
      <div className="h-full rounded-full bg-primary" style={{ width: `${Math.round((known / Math.max(1, of)) * 100)}%` }} />
    </div>
  );
}

/** Reads the documents for what is still asked. What it finds waits to be taken, topic by topic. */
export function FillIn({ productId, documents, waiting, onDocuments }: { productId: number | null; documents: number; waiting: number; onDocuments: () => void }) {
  const utils = trpc.useUtils();
  const read = trpc.knowledgeBase.fillIn.useMutation({
    onSuccess: ({ topics, questions }) => {
      const parts = [topics && `${topics} ${topics === 1 ? "fact" : "facts"}`, questions && `${questions} ${questions === 1 ? "question" : "questions"}`].filter(Boolean);
      if (parts.length) toast.success(`Found ${parts.join(" and ")}`, { description: "Read each one through: it is used once you press Use it." });
      else toast.info("The documents answer nothing that is still missing.");
      void utils.knowledgeBase.facts.invalidate();
      void utils.knowledgeBase.coverage.invalidate();
    },
    onError: (e) => toast.error(e.message),
  });
  return (
    <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border/60 pt-4">
      <Button size="sm" variant="outline" className="gap-1.5" disabled={!documents || read.isPending} onClick={() => read.mutate({ productId })}>
        {read.isPending ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />} {read.isPending ? "Reading the documents" : waiting ? "Read the documents again" : "Fill in from the documents"}
      </Button>
      <p className="min-w-0 flex-1 basis-56 text-xs text-muted-foreground">
        {documents
          ? waiting ? `${waiting} found and waiting for you to read, among the facts below and under Questions.` : "Writes down what the documents already answer. Nothing is used until you have read it and pressed Use it."
          : <>Add a <button type="button" className="underline" onClick={onDocuments}>document or web page</button> first, and much of this can be filled in from it.</>}
      </p>
    </div>
  );
}

/** "9 of 16 things known", and a way to each that is missing. */
export function WhatIsMissing({ of: c, productId, canWrite, onTopic, onDocuments }: {
  of: KnowledgeCoverage;
  productId: number | null;
  canWrite: boolean;
  onTopic: (key: string) => void;
  onDocuments: () => void;
}) {
  const chip = "tap inline-flex items-center gap-1 rounded-full border border-dashed border-border px-2.5 py-1 text-xs text-muted-foreground hover:border-foreground/40 hover:text-foreground";
  const elsewhere = { profile: productId != null ? `/products/${productId}` : "/v2/settings/branding", audience: `/are/icp${productId != null ? `?product=${productId}` : ""}` };
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3">
        <CoverageBar known={c.known} of={c.of} className="flex-1" />
        <span className="shrink-0 text-[13px] font-medium tabular-nums">{c.known} of {c.of}</span>
      </div>
      {c.missing.length === 0 ? <p className="text-xs text-muted-foreground">Everything asked here has an answer. Keep it up to date: this is what goes into emails, replies and chats.</p> : (
        <div>
          <p className="mb-2 text-xs text-muted-foreground">Still missing. Where nothing is written, the AI leaves it out or says the team will follow up.</p>
          <div className="flex flex-wrap gap-1.5">
            {c.missing.map((m) => {
              if (!canWrite) return <span key={m.key} className="rounded-full border border-dashed border-border px-2.5 py-1 text-xs text-muted-foreground">{m.label}</span>;
              if (m.in === "facts") return <button key={m.key} type="button" className={chip} onClick={() => onTopic(m.key)}>{m.label}</button>;
              if (m.in === "documents") return <button key={m.key} type="button" className={chip} onClick={onDocuments}>{m.label}</button>;
              return <Link key={m.key} href={elsewhere[m.in]} className={chip}>{m.label} <ArrowRight className="size-3" /></Link>;
            })}
          </div>
        </div>
      )}
    </div>
  );
}
