/**
 * The pages of a website, to choose from (owner, 2027-01-02). The ones that
 * usually tell what is sold come first and are ticked; a person decides.
 */
import { useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { trpc, type RouterOutputs } from "@/lib/trpc";

export type FoundPage = RouterOutputs["knowledgeBase"]["sitePages"]["pages"][number];
/** What one press adds at most (the server holds to it too). */
export const PAGES_AT_ONCE = 25;
/** Ticked to begin with: the likely ones, and no more than somebody will read through. */
export const ticked = (pages: FoundPage[]) => new Set(pages.filter((p) => p.likely && !p.have).slice(0, 10).map((p) => p.url));

const shortUrl = (url: string) => { const u = new URL(url); return `${u.hostname.replace(/^www\./, "")}${u.pathname === "/" ? "" : u.pathname}`; };

export function SitePages({ pages, productId, onDone }: { pages: FoundPage[]; productId: number | null; onDone: () => void }) {
  const utils = trpc.useUtils();
  const [chosen, setChosen] = useState(() => ticked(pages));
  const add = trpc.knowledgeBase.addPages.useMutation({
    onSuccess: ({ added }) => {
      toast.success(`Reading ${added} ${added === 1 ? "page" : "pages"}…`);
      void utils.knowledgeBase.list.invalidate();
      void utils.knowledgeBase.coverage.invalidate();
      onDone();
    },
    onError: (e) => toast.error(e.message),
  });
  const turn = (url: string, on: boolean) => setChosen((was) => { const now = new Set(was); if (on) now.add(url); else now.delete(url); return now; });
  return (
    <div className="rounded-lg border border-border/70">
      <ul className="max-h-80 divide-y divide-border/60 overflow-y-auto" aria-label="Pages of the website">
        {pages.map((p) => (
          <li key={p.url}>
            <label className={`flex items-center gap-3 px-3.5 py-2 ${p.have ? "opacity-60" : "cursor-pointer hover:bg-muted/50"}`}>
              <Checkbox checked={p.have || chosen.has(p.url)} disabled={p.have} aria-label={p.label} onCheckedChange={(on) => turn(p.url, on === true)} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px]">{p.label}</span>
                <span className="block truncate text-xs text-muted-foreground" title={p.url}>{p.have ? "Here already" : shortUrl(p.url)}</span>
              </span>
            </label>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-2 border-t border-border/60 px-3.5 py-2.5">
        <span className="min-w-0 flex-1 basis-full text-xs text-muted-foreground sm:basis-0">{chosen.size > PAGES_AT_ONCE ? `At most ${PAGES_AT_ONCE} at once.` : "Choose the ones that say what you sell, to whom and for how much."}</span>
        <Button size="sm" variant="ghost" disabled={add.isPending} onClick={onDone}>Cancel</Button>
        <Button size="sm" disabled={!chosen.size || chosen.size > PAGES_AT_ONCE || add.isPending} onClick={() => add.mutate({ productId, urls: pages.filter((p) => chosen.has(p.url)).map((p) => p.url) })}>
          {add.isPending && <Loader2 className="mr-1 size-3.5 animate-spin" />}Add {chosen.size} {chosen.size === 1 ? "page" : "pages"}
        </Button>
      </div>
    </div>
  );
}
