import { Home, Search, SearchX } from "lucide-react";
import { Link, useLocation } from "wouter";
import { Button } from "@/components/ui/button";
import { openCommandPalette } from "@/components/usip/CommandPalette";
import { EmptyState, Shell } from "@/components/usip/Shell";

/** An address with no page, for somebody signed in: the menu stays, and search is one click away. */
export default function UnknownPage() {
  const [path] = useLocation();
  const shown = path.length > 60 ? `${path.slice(0, 60)}…` : path;
  return (
    <Shell title="Page not found">
      <EmptyState
        icon={SearchX}
        title="There's no page at this address"
        description={`Nothing in Velocity is at ${shown}. The link may have a typo, or the page has moved.`}
        action={
          <div className="flex flex-wrap justify-center gap-2">
            <Button asChild variant="outline" size="sm"><Link href="/v2/home"><Home className="size-4" /> Home</Link></Button>
            <Button variant="outline" size="sm" onClick={openCommandPalette}><Search className="size-4" /> Search for it</Button>
          </div>
        }
      />
    </Shell>
  );
}
