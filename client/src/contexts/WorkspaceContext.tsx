import { neverAnswered, reconnectInterval } from "@/lib/connection";
import { trpc } from "@/lib/trpc";
import {
  WORKSPACE_UNAVAILABLE_EVENT,
  chooseWorkspace,
  getActiveWorkspaceId,
  keepAcrossWorkspaceSwitch,
  setActiveWorkspaceId,
  tabMove,
} from "@/lib/activeWorkspace";
import { assistantStore } from "@/lib/assistantStore";
import { askBeforeLeaving, dropUnsaved } from "@/lib/leaveGuard";
import { useQueryClient } from "@tanstack/react-query";
import { createContext, Fragment, ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";

type WS = {
  id: number; name: string; slug: string; plan: string;
  role: "super_admin" | "admin" | "manager" | "rep";
  /** Set when archived: badged in the switcher, open to super admins only (G36). */
  archivedAt?: Date | string | null;
};

type WorkspaceCtx = {
  workspaces: WS[];
  current: WS | null;
  switchTo: (id: number) => void;
  /** How often this tab changed workspace; 0 until it does. */
  switches: number;
  isLoading: boolean;
  /** The list has not loaded and the last try failed: `workspaces` is empty because nobody knows. */
  unreachable: boolean;
  retry: () => void;
};

const Ctx = createContext<WorkspaceCtx>({ workspaces: [], current: null, switchTo: () => {}, switches: 0, isLoading: true, unreachable: false, retry: () => {} });

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const utils = trpc.useUtils();
  const queryClient = useQueryClient();
  const listQuery = trpc.workspace.list.useQuery(undefined, { staleTime: 60_000, refetchInterval: reconnectInterval });
  const { data, isLoading, refetch } = listQuery;
  const unreachable = neverAnswered(listQuery);
  const retry = useCallback(() => { void refetch(); }, [refetch]);
  // Per TAB (lib/activeWorkspace.ts): switching here must not retarget the
  // requests of another open tab (audit 2026-10-20).
  const [currentId, setCurrentId] = useState<number | null>(() => {
    const v = getActiveWorkspaceId();
    return v ? Number(v) : null;
  });
  const [switches, setSwitches] = useState(0);

  /**
   * Clear every cached query but the workspace list, and refetch what is on
   * screen. Invalidating alone kept the old workspace's rows showing until
   * each refetch landed (audit 2026-10-20, P114).
   */
  const clearWorkspaceData = useCallback(() => {
    void queryClient.resetQueries({ predicate: (q) => !keepAcrossWorkspaceSwitch(q.queryKey) });
    // The assistant's conversation is the old workspace's too: its names,
    // emails and answers stay behind (audit 2026-10-20, G39).
    assistantStore.reset();
    // And so is what the page itself holds: an open form, a picked record (2026-12-31).
    setSwitches((n) => n + 1);
  }, [queryClient]);

  // The server refused this tab's workspace (G11): reload the list, and the
  // effect below moves the tab somewhere the person still belongs.
  useEffect(() => {
    const onUnavailable = () => { void utils.workspace.list.invalidate(); };
    window.addEventListener(WORKSPACE_UNAVAILABLE_EVENT, onUnavailable);
    return () => window.removeEventListener(WORKSPACE_UNAVAILABLE_EVENT, onUnavailable);
  }, [utils]);

  // Set once the list has answered with nothing: signed up, not in a workspace yet.
  const hadNone = useRef(false);
  useEffect(() => {
    if (!data) return;
    if (data.length === 0) { hadNone.current = true; return; }
    const { to, clear } = tabMove(data as WS[], currentId, hadNone.current);
    hadNone.current = false;
    if (to != null) {
      setCurrentId(to);
      setActiveWorkspaceId(to);
    }
    // Moved off a workspace it lost, or in the first one it ever had: what the
    // tab holds is that workspace's, or the refusals from before there was one.
    if (clear) clearWorkspaceData();
  }, [data, currentId, clearWorkspaceData]);

  const switchTo = useCallback(
    (id: number) => {
      // Every other way off a page asked about edits that weren't saved; this one took them without a word (2026-12-31).
      askBeforeLeaving(() => {
        dropUnsaved();
        setCurrentId(id);
        setActiveWorkspaceId(id);
        // Everything reloads for the new workspace, from empty (P114).
        clearWorkspaceData();
      });
    },
    [clearWorkspaceData],
  );

  const value = useMemo<WorkspaceCtx>(() => {
    const list = (data ?? []) as WS[];
    const current = list.find((w) => w.id === currentId) ?? chooseWorkspace(list, null) ?? list[0] ?? null;
    return { workspaces: list, current, switchTo, switches, isLoading, unreachable, retry };
  }, [data, currentId, switchTo, switches, isLoading, unreachable, retry]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useWorkspace = () => useContext(Ctx);

/**
 * Opens what is inside afresh on a workspace switch (2026-12-31). The address
 * stays, so the page stayed too, with everything it held: a lead ticked in one
 * workspace was still "1 selected" in the next, with Send email and Delete
 * beside it. Only Settings opened its sections afresh by itself.
 */
export function FreshPerWorkspace({ children }: { children: ReactNode }) {
  const { switches } = useWorkspace();
  return <Fragment key={switches}>{children}</Fragment>;
}
