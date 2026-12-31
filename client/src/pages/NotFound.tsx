import { Home, SearchX } from "lucide-react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { usePageTitle } from "@/lib/usePageTitle";

/**
 * An address with no page, for a visitor. Somebody signed in gets UnknownPage,
 * inside the app with its menu. This was a stock page in slate and blue that
 * followed neither the theme nor dark mode (2026-12-31).
 */
export default function NotFound() {
  usePageTitle("Page not found");
  return (
    <div className="min-h-screen flex items-center justify-center bg-background p-6 text-foreground">
      <div className="w-full max-w-sm text-center space-y-4">
        <SearchX className="mx-auto size-8 text-muted-foreground" aria-hidden="true" />
        <div className="space-y-1">
          <h1 className="text-base font-semibold">There's no page at this address</h1>
          <p className="text-sm text-muted-foreground">The link may have a typo, or the page has moved.</p>
        </div>
        <Button asChild variant="outline" size="sm"><Link href="/"><Home className="size-4" /> Go to the start page</Link></Button>
      </div>
    </div>
  );
}
