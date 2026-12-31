/**
 * Visual Canvas Sequence Builder
 * Uses React Flow (@xyflow/react) to provide a drag-and-drop canvas for
 * building multi-step, branching email sequences.
 *
 * Node types: start | email | wait | condition | action | goal
 * (the engine does not run condition or goal yet, and the canvas says so: O21)
 * Features:
 *   - Click any node to open NodeEditPanel (inline edit all fields)
 *   - Email nodes: three-tab mode selector (Typed / Template / AI-dynamic)
 *   - Settings button opens SequenceSettingsPanel (name, send window, reply detection)
 *   - Palette sidebar, undo/redo (50 steps), 30-s autosave, lifecycle guard
 */
import { chipStyle, chipText } from "@/lib/chipText";
import "@xyflow/react/dist/style.css";
import {
  Background,
  BackgroundVariant,
  Controls,
  type Edge,
  type EdgeChange,
  Handle,
  type Node,
  type NodeChange,
  type NodeProps,
  Panel,
  Position,
  ReactFlow,
  addEdge,
  applyEdgeChanges,
  applyNodeChanges,
  useReactFlow,
} from "@xyflow/react";
import { Button } from "@/components/ui/button";
import { trpc } from "@/lib/trpc";
import { confirmAction } from "@/components/usip/Common";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  GitBranch,
  Link2,
  Mail,
  Play,
  Plus,
  Save,
  Settings2,
  UserPlus,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams } from "wouter";
import { toast } from "sonner";
import { NodeEditPanel, type NodeData } from "@/components/usip/canvas/NodeEditPanel";
import { PhoneRailButton, ResponsiveRail } from "@/components/usip/ResponsiveRail";
import {
  SequenceSettingsPanel,
  type SequenceSettings,
} from "@/components/usip/canvas/SequenceSettingsPanel";
import { NOT_RUN_NODE_TYPES, canvasNotRunNotes } from "@/lib/canvasSupport";
import { QueryError } from "@/components/usip/Shell";

/* ─── Node type colours ─────────────────────────────────────────────────── */
const NODE_COLORS: Record<string, string> = {
  start: "#14B89A",
  email: "#3B82F6",
  wait: "#F59E0B",
  condition: "#8B5CF6",
  action: "#EC4899",
  goal: "#10B981",
  linkedin_dm: "#0A66C2",
  linkedin_invite: "#0A66C2",
};

const NODE_ICONS: Record<string, React.FC<any>> = {
  start: Play,
  email: Mail,
  wait: Clock,
  condition: GitBranch,
  action: Zap,
  goal: CheckCircle2,
  linkedin_dm: Link2,
  linkedin_invite: UserPlus,
};

/* ─── Custom node component ─────────────────────────────────────────────── */
function CanvasNode({ data, type, selected }: NodeProps) {
  const color = NODE_COLORS[type ?? "email"] ?? "#6B7280";
  const Icon = NODE_ICONS[type ?? "email"] ?? Mail;
  const isCondition = type === "condition";
  const isStart = type === "start";
  const notRun = (NOT_RUN_NODE_TYPES as readonly string[]).includes(type ?? "");

  // Show email mode badge on email nodes
  const emailMode = (data as NodeData).emailMode;
  const emailModeBadge: Record<string, { label: string; color: string }> = {
    dynamic: { label: "AI", color: "#3B82F6" },
    template: { label: "TPL", color: "#8B5CF6" },
    typed: { label: "TXT", color: "#6B7280" },
  };
  const modeBadge = type === "email" && emailMode ? emailModeBadge[emailMode] : null;

  return (
    <div
      className="rounded-lg border-2 bg-card shadow-md min-w-[160px] max-w-[220px] cursor-pointer transition-shadow"
      style={{
        borderColor: selected ? color : color + "88",
        boxShadow: selected ? `0 0 0 2px ${color}44` : undefined,
      }}
    >
      {/* Top handle (all except start) */}
      {!isStart && (
        <Handle type="target" position={Position.Top} className="!bg-muted-foreground" />
      )}

      <div className="flex items-center gap-2 px-3 py-2 rounded-t-md" style={{ backgroundColor: color + "22" }}>
        <Icon className="size-4 shrink-0" style={{ color }} />
        <span className="text-xs font-semibold uppercase tracking-wide" style={{ color: chipText(color) }}>
          {type}
        </span>
        {modeBadge && (
          <span
            className="ml-auto text-[10px] font-bold px-1.5 py-0.5 rounded"
            style={chipStyle(modeBadge.color)}
          >
            {modeBadge.label}
          </span>
        )}
        {notRun && (
          <span className="ml-auto text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-100 text-amber-900" title="Not available yet: the engine skips this node">
            NOT RUN
          </span>
        )}
      </div>

      <div className="px-3 py-2 text-xs text-foreground">
        {data.label ? (
          <span className="font-medium">{String(data.label)}</span>
        ) : (
          <span className="text-muted-foreground italic">Click to configure…</span>
        )}
        {Boolean(data.description) && (
          <div className="text-muted-foreground mt-0.5 truncate">{String(data.description as string)}</div>
        )}
      </div>

      {/* Bottom handle (all except condition + goal) */}
      {!isCondition && type !== "goal" && (
        <Handle type="source" position={Position.Bottom} className="!bg-muted-foreground" />
      )}

      {/* Condition: TRUE / FALSE handles */}
      {isCondition && (
        <>
          <Handle
            type="source"
            position={Position.Bottom}
            id="true"
            style={{ left: "30%", backgroundColor: "#10B981" }}
          />
          <Handle
            type="source"
            position={Position.Bottom}
            id="false"
            style={{ left: "70%", backgroundColor: "#EF4444" }}
          />
          <div className="flex justify-between px-3 pb-2 text-[10px] text-muted-foreground">
            <span style={{ color: chipText("#10B981") }}>TRUE</span>
            <span style={{ color: chipText("#EF4444") }}>FALSE</span>
          </div>
        </>
      )}
    </div>
  );
}

const nodeTypes = {
  start: CanvasNode,
  email: CanvasNode,
  wait: CanvasNode,
  condition: CanvasNode,
  action: CanvasNode,
  goal: CanvasNode,
  linkedin_dm: CanvasNode,
  linkedin_invite: CanvasNode,
};

/* ─── Palette entry ─────────────────────────────────────────────────────── */
/**
 * Condition and Goal are offered but not available (audit 2026-10-20, O21):
 * the engine skips both, and follows only a condition's TRUE path. They stay
 * in the palette, disabled and saying so, so nobody builds on them. An Action
 * only ever creates a task, so it is offered as what it is.
 */
const PALETTE_ITEMS: ReadonlyArray<{ type: string; label: string; description: string; notYet?: boolean }> = [
  { type: "email", label: "Email step", description: "Writes an email draft to review (or auto-send)" },
  { type: "wait", label: "Wait", description: "Delay before next step" },
  { type: "condition", label: "Condition", description: "Not available yet: the engine can't branch", notYet: true },
  { type: "action", label: "Task", description: "Create a task for the rep" },
  { type: "goal", label: "Goal", description: "Not available yet: nothing watches for goals", notYet: true },
  { type: "linkedin_dm", label: "LinkedIn DM", description: "Send a LinkedIn direct message" },
  { type: "linkedin_invite", label: "LinkedIn Invite", description: "Send a LinkedIn connection request" },
];

/* ─── Undo/redo stack ───────────────────────────────────────────────────── */
type HistoryEntry = { nodes: Node[]; edges: Edge[] };

function useHistory(initial: HistoryEntry) {
  const [stack, setStack] = useState<HistoryEntry[]>([initial]);
  const [cursor, setCursor] = useState(0);

  const push = useCallback((entry: HistoryEntry) => {
    setStack((s) => {
      const next = s.slice(0, cursor + 1);
      next.push(entry);
      if (next.length > 50) next.shift();
      return next;
    });
    setCursor((c) => Math.min(c + 1, 49));
  }, [cursor]);

  const undo = useCallback(() => {
    setCursor((c) => Math.max(c - 1, 0));
    return stack[Math.max(cursor - 1, 0)];
  }, [stack, cursor]);

  const redo = useCallback(() => {
    setCursor((c) => Math.min(c + 1, stack.length - 1));
    return stack[Math.min(cursor + 1, stack.length - 1)];
  }, [stack, cursor]);

  return { push, undo, redo, canUndo: cursor > 0, canRedo: cursor < stack.length - 1, current: stack[cursor] };
}

/* ─── Main canvas component ─────────────────────────────────────────────── */
function CanvasInner({
  sequenceId,
  seqStatus,
  seqName,
  seqDescription,
  seqSettings,
}: {
  sequenceId: number;
  seqStatus: string;
  seqName: string;
  seqDescription?: string | null;
  seqSettings: SequenceSettings;
}) {
  // Sequence is editable in `draft` and `paused` states — paused is when
  // a user typically WANTS to make changes. Only lock while it's actively
  // sending (`active`) or archived for historical reference (`archived`).
  const readOnly = seqStatus === "active" || seqStatus === "archived";
  const { fitView } = useReactFlow();

  const [nodes, setNodes] = useState<Node[]>([]);
  const [edges, setEdges] = useState<Edge[]>([]);
  const [saveState, setSaveState] = useState<"saved" | "unsaved" | "saving">("saved");
  const autosaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Latest unsaved canvas, so we can flush it if the user navigates away
  // before the debounce fires (previously a 30s window of silent data loss).
  const pendingSave = useRef<{ n: Node[]; e: Edge[] } | null>(null);
  /** The stored canvas this view was loaded from; a save must still find it there (L2). */
  const baseVersion = useRef<string | undefined>(undefined);
  const flushRef = useRef<() => void>(() => {});
  const history = useHistory({ nodes: [], edges: [] });

  // Panel state
  const [selectedNode, setSelectedNode] = useState<Node<NodeData> | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);

  const utils = trpc.useUtils();
  const canvasQ = trpc.sequences.getCanvas.useQuery({ id: sequenceId });
  const saveCanvas = trpc.sequences.saveCanvas.useMutation({
    onSuccess: (r) => { baseVersion.current = r.version; setSaveState("saved"); },
    onError: (e) => { setSaveState("unsaved"); toast.error(e.message); },
  });
  // updateMeta, not update: update's .strict() patch takes only name,
  // description and dailyCap, so saving settings here ALWAYS failed and the
  // time zone chosen in this panel never reached the server (audit
  // 2026-10-20, O8/O9). updateMeta merges settings into what is stored.
  const updateSequence = trpc.sequences.updateMeta.useMutation({
    onSuccess: () => {
      invalidateSequenceReads(utils);
      toast.success("Sequence settings saved");
    },
    onError: (e) => toast.error(e.message),
  });

  // Hydrate from server
  useEffect(() => {
    if (!canvasQ.data) return;
    baseVersion.current = canvasQ.data.version || undefined;
    const rfNodes: Node[] = canvasQ.data.nodes.map((n: any) => ({
      id: n.id,
      type: n.type,
      position: { x: n.positionX, y: n.positionY },
      data: (n.data as Record<string, unknown> | null) ?? {},
    }));
    const rfEdges: Edge[] = canvasQ.data.edges.map((e: any) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      sourceHandle: e.sourceHandle ?? undefined,
      label: e.label ?? undefined,
    }));

    // Seed a Start node if canvas is empty
    if (rfNodes.length === 0) {
      rfNodes.push({
        id: "start-1",
        type: "start",
        position: { x: 250, y: 50 },
        data: { label: "Sequence start" },
      });
    }
    setNodes(rfNodes);
    setEdges(rfEdges);
    setTimeout(() => fitView({ padding: 0.2 }), 100);
  }, [canvasQ.data]);

  const doSave = useCallback((n: Node[], e: Edge[]) => {
    setSaveState("saving");
    pendingSave.current = null;
    saveCanvas.mutate({
      id: sequenceId,
      baseVersion: baseVersion.current,
      nodes: n.map((nd) => ({
        id: nd.id,
        type: nd.type as any,
        positionX: Math.round(nd.position.x),
        positionY: Math.round(nd.position.y),
        data: nd.data as Record<string, any>,
      })),
      edges: e.map((ed) => ({
        id: ed.id,
        source: ed.source,
        target: ed.target,
        sourceHandle: ed.sourceHandle ?? null,
        label: typeof ed.label === "string" ? ed.label : null,
      })),
    });
  }, [sequenceId, saveCanvas]);

  const triggerAutosave = useCallback((n: Node[], e: Edge[]) => {
    if (readOnly) return;
    setSaveState("unsaved");
    pendingSave.current = { n, e };
    if (autosaveTimer.current) clearTimeout(autosaveTimer.current);
    // 2.5s debounce (was 30s). Combined with the unmount flush below, edits
    // can no longer be silently lost by navigating away mid-window.
    autosaveTimer.current = setTimeout(() => doSave(n, e), 2_500);
  }, [readOnly, doSave]);

  // Keep a fresh flush closure and run it once on unmount so any pending
  // (debounced-but-not-yet-fired) edit is persisted before leaving.
  flushRef.current = () => {
    if (autosaveTimer.current) clearTimeout(autosaveTimer.current);
    const p = pendingSave.current;
    if (p && !readOnly) doSave(p.n, p.e);
  };
  useEffect(() => () => flushRef.current(), []);

  /**
   * Only an EDIT is saved (audit 2026-10-20, L2). React Flow reports a
   * "dimensions" change for every node it measures as the canvas first draws,
   * and a "select" change for every click; both counted as edits, so merely
   * opening the canvas marked it unsaved and wrote it back 2.5 s later — and a
   * teammate who only looked could overwrite someone else's work. A drag saves
   * once, when it ends.
   */
  const onNodesChange = useCallback((changes: NodeChange[]) => {
    const edited = changes.some((c) => c.type !== "dimensions" && c.type !== "select" && !(c.type === "position" && c.dragging));
    setNodes((nds) => {
      const next = applyNodeChanges(changes, nds);
      if (edited) triggerAutosave(next, edges);
      return next;
    });
  }, [edges, triggerAutosave]);

  const onEdgesChange = useCallback((changes: EdgeChange[]) => {
    const edited = changes.some((c) => c.type !== "select");
    setEdges((eds) => {
      const next = applyEdgeChanges(changes, eds);
      if (edited) triggerAutosave(nodes, next);
      return next;
    });
  }, [nodes, triggerAutosave]);

  const onConnect = useCallback((params: any) => {
    if (readOnly) return;
    setEdges((eds) => {
      const next = addEdge({ ...params, animated: true }, eds);
      triggerAutosave(nodes, next);
      return next;
    });
  }, [readOnly, nodes, triggerAutosave]);

  // Node click → open edit panel
  const onNodeClick = useCallback((_: React.MouseEvent, node: Node) => {
    setSettingsOpen(false);
    setSelectedNode(node as Node<NodeData>);
  }, []);

  // Close panel when clicking canvas background
  const onPaneClick = useCallback(() => {
    setSelectedNode(null);
  }, []);

  // Apply node data changes from the edit panel
  const handleNodeSave = useCallback((nodeId: string, data: NodeData) => {
    setNodes((nds) => {
      const next = nds.map((n) => n.id === nodeId ? { ...n, data } : n);
      triggerAutosave(next, edges);
      return next;
    });
    toast.success("Step updated");
  }, [edges, triggerAutosave]);

  const handleSaveNow = () => {
    if (readOnly) return;
    setSaveState("saving");
    saveCanvas.mutate({
      id: sequenceId,
      baseVersion: baseVersion.current,
      nodes: nodes.map((nd) => ({
        id: nd.id,
        type: nd.type as any,
        positionX: Math.round(nd.position.x),
        positionY: Math.round(nd.position.y),
        data: nd.data as Record<string, any>,
      })),
      edges: edges.map((ed) => ({
        id: ed.id,
        source: ed.source,
        target: ed.target,
        sourceHandle: ed.sourceHandle ?? null,
        label: typeof ed.label === "string" ? ed.label : null,
      })),
    });
  };

  const addNodeFromPalette = (type: string, label: string, description: string) => {
    if (readOnly) return;
    setPaletteOpen(false);
    const id = `${type}-${Date.now()}`;
    const defaultData: NodeData = {
      label,
      description,
      ...(type === "email" ? { emailMode: "typed" } : {}),
      ...(type === "wait" ? { delayDays: 1, delayHours: 0 } : {}),
      ...(type === "condition" ? { branchOn: "email_opened", branchTrueLabel: "Yes", branchFalseLabel: "No" } : {}),
    };
    const newNode: Node = {
      id,
      type,
      position: { x: 200 + Math.random() * 100, y: 200 + Math.random() * 100 },
      data: defaultData,
    };
    setNodes((nds) => {
      const next = [...nds, newNode];
      triggerAutosave(next, edges);
      return next;
    });
    // Immediately open the edit panel for the new node
    setSelectedNode(newNode as Node<NodeData>);
    setSettingsOpen(false);
  };

  // Named on the time zone picker's default choice (U15).
  const { timezone: workspaceZone } = useWorkspaceTimezone();

  const handleSettingsSave = (patch: {
    name: string;
    description: string;
    settings: SequenceSettings;
  }) => {
    const { timezone, sendWindowStart, sendWindowEnd, skipWeekends, replyDetection } = patch.settings;
    // No exit conditions: the panel no longer offers toggles nothing read (O27).
    updateSequence.mutate({
      id: sequenceId,
      name: patch.name,
      description: patch.description,
      // null clears it back to the workspace's zone.
      settings: { timezone: timezone || null, sendWindowStart, sendWindowEnd, skipWeekends, replyDetection },
    });
  };

  const anyPanelOpen = selectedNode !== null || settingsOpen;
  const notRunNotes = canvasNotRunNotes(nodes, edges);

  // A failed load is not an empty canvas (audit X1.6): building on a blank
  // one and saving would replace the steps that failed to load.
  if (canvasQ.error && !canvasQ.data) {
    return <div className="flex h-full items-center justify-center"><QueryError what="this sequence's steps" message={canvasQ.error.message} onRetry={() => { void canvasQ.refetch(); }} /></div>;
  }

  return (
    <div className="flex h-full">
      {/* Palette sidebar — a sheet on a phone, opened from the canvas */}
      <ResponsiveRail
        title="Node palette"
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        className="w-52 shrink-0 border-r bg-card"
      >
        <div className="flex-1 min-h-0 flex flex-col gap-1 p-3 overflow-y-auto">
          <div className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">Node palette</div>
          {PALETTE_ITEMS.map((item) => {
            const color = NODE_COLORS[item.type];
            const Icon = NODE_ICONS[item.type];
            return (
              <button
                key={item.type}
                disabled={readOnly || item.notYet}
                title={item.notYet ? "Not available yet" : undefined}
                onClick={() => addNodeFromPalette(item.type, item.label, item.description)}
                className="flex items-start gap-2 rounded-md border p-2 text-left text-sm hover:bg-secondary transition disabled:opacity-40"
                style={{ borderColor: color + "66" }}
              >
                <Icon className="size-4 mt-0.5 shrink-0" style={{ color }} />
                <div>
                  <div className="font-medium text-xs">{item.label}</div>
                  <div className="text-[10px] text-muted-foreground">{item.description}</div>
                </div>
              </button>
            );
          })}

          <p className="mt-2 text-[10px] text-muted-foreground">
            Email steps write drafts: nothing is sent until someone reviews and sends them, or auto-send (if it's on) does.
          </p>

          {readOnly && (
            <div className="mt-4 rounded-md bg-amber-50 border border-amber-200 p-2 text-xs text-amber-800 flex items-start gap-1.5">
              <AlertTriangle className="size-3.5 shrink-0 mt-0.5" />
              Canvas is read-only while sequence is {seqStatus}.
            </div>
          )}

          <div className="mt-auto pt-4">
            <Button
              size="sm"
              variant="outline"
              className="w-full gap-1.5 text-xs"
              onClick={() => { setSettingsOpen(true); setSelectedNode(null); setPaletteOpen(false); }}
            >
              <Settings2 className="size-3.5" /> Sequence settings
            </Button>
          </div>
        </div>
      </ResponsiveRail>

      {/* Canvas area — shrinks when a panel is open; on a phone the panel
          covers it instead (there is no room beside it) */}
      <div className={`flex-1 min-w-0 relative overflow-hidden transition-all ${anyPanelOpen ? "md:mr-80" : ""}`}>
        <ReactFlow
          nodes={nodes}
          edges={edges}
          onNodesChange={readOnly ? undefined : onNodesChange}
          onEdgesChange={readOnly ? undefined : onEdgesChange}
          onConnect={readOnly ? undefined : onConnect}
          onNodeClick={onNodeClick}
          onPaneClick={onPaneClick}
          nodeTypes={nodeTypes}
          fitView
          minZoom={0.25}
          maxZoom={2}
          deleteKeyCode={readOnly ? null : "Backspace"}
        >
          <Background variant={BackgroundVariant.Dots} gap={20} size={1} />
          <Controls />
          <Panel position="top-left" className="md:hidden">
            <PhoneRailButton onClick={() => setPaletteOpen(true)} icon={Plus} className="bg-card">
              {readOnly ? "Steps" : "Add step"}
            </PhoneRailButton>
          </Panel>
          <Panel position="top-right" className="flex items-center gap-2">
            <span className={`text-xs px-2 py-1 rounded-full ${saveState === "saved" ? "bg-green-100 text-green-700" : saveState === "saving" ? "bg-yellow-100 text-yellow-700" : "bg-muted text-muted-foreground"}`}>
              {saveState === "saved" ? "Saved" : saveState === "saving" ? "Saving…" : "Unsaved changes"}
            </span>
            {!readOnly && (
              <Button size="sm" onClick={handleSaveNow} disabled={saveCanvas.isPending}>
                <Save className="size-4" /> Save now
              </Button>
            )}
          </Panel>
        </ReactFlow>

        {/* What on this canvas will not run as drawn (O21) — said, not hidden. */}
        {notRunNotes.length > 0 && (
          <div role="note" className="absolute left-3 right-3 bottom-3 md:right-auto md:max-w-md z-[5] rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 shadow-sm dark:border-amber-900/50 dark:bg-amber-950/60 dark:text-amber-200">
            <div className="font-semibold flex items-center gap-1.5"><AlertTriangle className="size-3.5" /> Not everything here runs yet</div>
            <ul className="mt-1 list-disc pl-4 space-y-0.5">{notRunNotes.map((n) => <li key={n}>{n}</li>)}</ul>
          </div>
        )}

        {/* Node edit panel — overlaid on right edge of canvas */}
        <NodeEditPanel
          node={selectedNode}
          readOnly={readOnly}
          onClose={() => setSelectedNode(null)}
          onSave={handleNodeSave}
        />

        {/* Sequence settings panel — overlaid on right edge of canvas */}
        <SequenceSettingsPanel
          open={settingsOpen}
          readOnly={readOnly}
          name={seqName}
          description={seqDescription}
          settings={seqSettings}
          onClose={() => setSettingsOpen(false)}
          onSave={handleSettingsSave}
          workspaceZone={workspaceZone}
        />
      </div>
    </div>
  );
}

/* ─── Page wrapper ──────────────────────────────────────────────────────── */
import { ReactFlowProvider } from "@xyflow/react";
import { SequenceReviewBanner } from "@/components/usip/SequenceReviewBanner";
import { useWorkspaceTimezone } from "@/hooks/useWorkspaceTimezone";
import { invalidateSequenceReads } from "@/lib/entityCache";

export default function SequenceCanvas() {
  const params = useParams<{ id: string }>();
  const sequenceId = Number(params.id);

  const seqQ = trpc.sequences.get.useQuery({ id: sequenceId });
  const utils = trpc.useUtils();
  const setStatus = trpc.sequences.setStatus.useMutation({
    onSuccess: () => invalidateSequenceReads(utils),
    onError: (e) => toast.error(e.message),
  });

  const seq = seqQ.data;

  const statusColor: Record<string, string> = {
    draft: "bg-muted text-muted-foreground",
    active: "bg-green-100 text-green-700",
    paused: "bg-yellow-100 text-yellow-700",
    archived: "bg-red-100 text-red-700",
  };

  return (
    <div className="flex flex-col h-full bg-background">
      {/* Header */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2 border-b bg-card shrink-0">
        <Link href="/sequences" aria-label="Back to sequences" className="text-muted-foreground hover:text-foreground transition">
          <ArrowLeft className="size-4" />
        </Link>
        {seqQ.error && !seq && (
          <button type="button" className="text-xs underline text-muted-foreground" onClick={() => { void seqQ.refetch(); }}>Retry</button>
        )}
        <div className="min-w-0 font-semibold text-sm truncate max-w-[55vw] sm:max-w-xs">{seq?.name ?? (seqQ.error ? "Couldn’t load this sequence" : "Loading…")}</div>
        {seq && (
          <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${statusColor[seq.status] ?? ""}`}>
            {seq.status}
          </span>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {seq?.status === "draft" && (
            <Button size="sm" variant="outline" onClick={() => setStatus.mutate({ id: sequenceId, status: "active" })}>
              <Play className="size-3.5" /> Activate
            </Button>
          )}
          {seq?.status === "active" && (
            <Button size="sm" variant="outline" onClick={() => setStatus.mutate({ id: sequenceId, status: "paused" })}>
              Pause
            </Button>
          )}
          {seq?.status === "paused" && (
            <Button size="sm" variant="outline" onClick={() => setStatus.mutate({ id: sequenceId, status: "active" })}>
              <Play className="size-3.5" /> Resume
            </Button>
          )}
          {(seq?.status === "draft" || seq?.status === "paused") && (
            <Button size="sm" variant="ghost" className="text-muted-foreground" onClick={() => confirmAction({ title: `Archive "${seq?.name ?? "this sequence"}"?`, description: "Everyone still enrolled is taken out for good. The sequence can be put back to draft, but they are not re-enrolled.", confirmLabel: "Archive" }, () => setStatus.mutate({ id: sequenceId, status: "archived" }))}>
              Archive
            </Button>
          )}
        </div>
      </div>

      {/* This sequence's drafts that wait, linked to exactly those (U15). */}
      <SequenceReviewBanner sequenceId={sequenceId} className="mx-4 mt-2 shrink-0" />

      {/* Canvas */}
      <div className="flex-1 overflow-hidden">
        {seqQ.isLoading ? (
          <div className="flex items-center justify-center h-full text-muted-foreground text-sm">Loading canvas…</div>
        ) : !seq ? (
          <div className="flex items-center justify-center h-full text-muted-foreground text-sm">Sequence not found.</div>
        ) : (
          <ReactFlowProvider>
            <CanvasInner
              sequenceId={sequenceId}
              seqStatus={seq.status}
              seqName={seq.name}
              seqDescription={seq.description}
              seqSettings={(seq.settings as SequenceSettings | null) ?? {}}
            />
          </ReactFlowProvider>
        )}
      </div>
    </div>
  );
}
