/**
 * Download everything in this workspace as one ZIP (services/workspaceExport).
 * It asks first, so "you may not" is said on the page; then the browser
 * downloads the file itself, which keeps a large one out of the page's memory.
 */
import { Download, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { trpc } from "@/lib/trpc";

export function DownloadEverythingButton({ disabled, className }: { disabled?: boolean; className?: string }) {
  const ask = trpc.dangerZone.exportUrl.useMutation({
    onSuccess: ({ url }) => {
      const a = document.createElement("a");
      a.href = url;
      a.download = "";
      a.click();
      toast.success("Your download is starting. A large workspace can take several minutes: keep this browser open.");
    },
    onError: (e) => toast.error(e.message),
  });
  return (
    <Button variant="outline" size="sm" className={className} disabled={disabled || ask.isPending} onClick={() => ask.mutate()}>
      {ask.isPending ? <Loader2 className="size-4 animate-spin" /> : <Download className="size-4" />}
      Download everything
    </Button>
  );
}
