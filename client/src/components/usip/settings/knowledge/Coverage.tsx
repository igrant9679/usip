/**
 * How much Velocity knows about the company or a product, what is missing, and
 * where each missing thing is written (owner, 2027-01-02).
 */
import { ArrowRight } from "lucide-react";
import { Link } from "wouter";
import type { KnowledgeCoverage } from "@shared/knowledgeTopics";

export function CoverageBar({ known, of, className = "" }: { known: number; of: number; className?: string }) {
  return (
    <div className={`h-1.5 overflow-hidden rounded-full bg-muted ${className}`} role="img" aria-label={`${known} of ${of} known`}>
      <div className="h-full rounded-full bg-primary" style={{ width: `${Math.round((known / Math.max(1, of)) * 100)}%` }} />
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
