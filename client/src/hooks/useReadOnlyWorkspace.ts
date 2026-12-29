import { useWorkspace } from "@/contexts/WorkspaceContext";
import { trpc } from "@/lib/trpc";

/**
 * The read-only window of the workspace on screen, or null: its membership
 * has ended, so it can be opened and exported but not changed. The server
 * refuses the changes (_core/workspace.workspaceWriteRefusal); this is for
 * saying so. Only an archived workspace is asked about.
 */
export function useReadOnlyWorkspace() {
  const { current } = useWorkspace();
  const q = trpc.workspace.current.useQuery(undefined, { enabled: !!current?.archivedAt, staleTime: 60_000 });
  return (current?.archivedAt && q.data?.readOnly) || null;
}
