/**
 * "This workspace's membership has ended": what still works, until which day,
 * and where to renew. On every page while the workspace is read-only (Terms,
 * section 17). Renders nothing for every other workspace.
 */
import { Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DownloadEverythingButton } from "@/components/usip/DownloadEverythingButton";
import { useReadOnlyWorkspace } from "@/hooks/useReadOnlyWorkspace";

export function ReadOnlyBanner() {
  const readOnly = useReadOnlyWorkspace();
  if (!readOnly) return null;
  return (
    <div
      role="status"
      data-testid="read-only-banner"
      className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-amber-500/40 bg-amber-500/10 px-4 py-2 text-[13px] text-amber-900 dark:text-amber-200"
    >
      <span className="inline-flex items-start gap-1.5">
        <Lock className="size-4 shrink-0 mt-0.5" aria-hidden="true" />
        {readOnly.message}
      </span>
      <DownloadEverythingButton className="h-7" />
      <Button asChild variant="outline" size="sm" className="h-7">
        <a href={readOnly.renewUrl} target="_blank" rel="noreferrer">Renew membership</a>
      </Button>
    </div>
  );
}
