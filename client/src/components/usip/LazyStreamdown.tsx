/**
 * Streamdown, loaded when it first renders (audit 2026-10-20, Phase 4, X2.4).
 *
 * The Markdown renderer brings its maths, diagram and code-highlighting
 * libraries with it, about 860 KB, and Calendar and the public proposal page
 * downloaded all of it to show a few paragraphs. Until it arrives the text
 * shows as it is, line breaks kept, so nothing is hidden while it loads.
 *
 * Its headings and lists are plain ones, drawn by .prose (index.css) like
 * every other formatted text: its own are sized for a page of documentation,
 * so two sections of one proposal had headings of two sizes (2027-01-01).
 */
import { Suspense, type ReactNode } from "react";
import { lazyChunk } from "@/lib/lazyChunk";

const Renderer = lazyChunk(() => import("streamdown").then((m) => ({ default: m.Streamdown })));

type Part = { children?: ReactNode; start?: number };
const PLAIN = {
  h1: ({ children }: Part) => <h1>{children}</h1>,
  h2: ({ children }: Part) => <h2>{children}</h2>,
  h3: ({ children }: Part) => <h3>{children}</h3>,
  h4: ({ children }: Part) => <h4>{children}</h4>,
  ul: ({ children }: Part) => <ul>{children}</ul>,
  ol: ({ children, start }: Part) => <ol start={start}>{children}</ol>,
  li: ({ children }: Part) => <li>{children}</li>,
};

export function Streamdown({ children }: { children: string }) {
  return (
    <Suspense fallback={<div className="whitespace-pre-wrap">{children}</div>}>
      <Renderer components={PLAIN}>{children}</Renderer>
    </Suspense>
  );
}
