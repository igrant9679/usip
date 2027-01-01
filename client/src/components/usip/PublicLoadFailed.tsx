import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";

/** What a visitor reads when a public page could not be loaded just now: see isPassingFault. */
export function PublicLoadFailed({ what, query }: { what: string; query: { refetch: () => unknown; isFetching: boolean } }) {
  return (
    <div className="text-center py-12" data-load-failed="">
      <h1 className="text-sm font-medium">We couldn't load {what} just now</h1>
      <p className="text-xs text-muted-foreground mt-1">Your link is probably fine. Check your connection and try again.</p>
      <Button size="sm" variant="outline" className="mt-4" onClick={() => query.refetch()} disabled={query.isFetching}>
        {query.isFetching ? <Loader2 className="size-3.5 animate-spin mr-1.5" /> : null}Try again
      </Button>
    </div>
  );
}
