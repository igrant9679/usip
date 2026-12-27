/**
 * The whole screen while the server has not answered the reads a page cannot
 * start without (lib/connection.ts). It keeps trying by itself; the button is
 * for someone who would rather not wait.
 */
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";

export function Reconnecting({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="min-h-screen flex items-center justify-center bg-background p-6">
      <div className="w-full max-w-sm text-center space-y-4" role="status">
        <Loader2 className="mx-auto size-6 animate-spin text-muted-foreground" aria-hidden="true" />
        <div className="space-y-1">
          <h1 className="text-base font-semibold">Reconnecting to Velocity</h1>
          <p className="text-sm text-muted-foreground">
            Velocity isn't answering right now. This hasn't signed you out, and the page opens by itself as soon as it's back.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={onRetry}>Try now</Button>
      </div>
    </div>
  );
}
